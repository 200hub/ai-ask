<script lang='ts'>
  import type { DesktopNote } from '$lib/types/desktop-note'
  import type { AddAction } from '$lib/utils/context-actions'
  import DeleteConfirm from '$lib/components/common/DeleteConfirm.svelte'
  import DesktopNoteTodoEditor from '$lib/components/DesktopNoteTodoEditor.svelte'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { desktopNotesStore as notes } from '$lib/stores/desktop-notes.svelte'
  import { knowledge } from '$lib/stores/knowledge.svelte'
  import { DEFAULT_DESKTOP_NOTE_TODO_PREFERENCES, DESKTOP_NOTES, KNOWLEDGE, WEB_MODELS } from '$lib/utils/constants'
  import { contextActions } from '$lib/utils/context-actions'
  import { SplitPane } from '@h-ai/ui/components/compounds/index'
  import { AiDocumentEditor } from '@h-ai/ui/components/scenes/ai/index'
  import { BookOpen, Check, ChevronLeft, ChevronRight, CircleAlert, Cloud, CodeXml, FileText, FolderOpen, HardDrive, ListChecks, MessagesSquare, NotebookPen, PanelLeft, Pin, PinOff, Plus, RefreshCw, Search, Trash2, X } from '@lucide/svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
  import { preserveSelection, titlePrefix, watchReadOnly, withTitlePrefix } from 'ai-ask-shared/note-editor'
  import { parseDesktopNoteTodos } from 'ai-ask-shared/todo'
  import { onMount, tick, untrack } from 'svelte'
  import LibrarySettings from './LibrarySettings.svelte'

  const t = i18n.t
  const filters = ['all', 'documents', 'pinned', 'todos'] as const
  const owner = $derived(notes.quickNotesOwner)
  const report = $derived(knowledge.report)
  let filter = $state<typeof filters[number]>('all')
  let collapsed = $state<'none' | 'first' | 'second'>('none')
  let width = $state(Math.round(Math.min(320, Math.max(230, window.innerWidth * 0.24))))
  let available = $state(0)
  let query = $state('')
  let search = $state('')
  let page = $state(0)
  let settings = $state(false)
  let removeId = $state('')
  let todoEditor = $state<DesktopNoteTodoEditor>()
  let preferences = $state({ ...DEFAULT_DESKTOP_NOTE_TODO_PREFERENCES } as import('ai-ask-shared/todo').DesktopNoteTodoPreferences)
  let requested: { id: string, owner: string | null } | undefined
  let source = $state(false)
  let sourceRequired = $state(false)
  let prefix = $state('')
  let info = $state('')
  let original = $state.raw<DesktopNote>()
  let title = $state('')
  let content = $state('')
  let dirty = $state(false)
  let failed = $state(false)
  let invalid = $state(false)
  let saving = $state(false)
  let composing = $state(false)
  let busy = $state(false)
  let editorKey = $state(0)
  let host = $state<HTMLElement | null>(null)
  let heading = $state<HTMLInputElement>()
  let list = $state<HTMLDivElement>()
  let pending: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout>
  let editOwner: string | null | undefined
  const docs = $derived(owner === undefined
    ? []
    : notes.activeNotes
    .filter(n => !n.sync.ownerId || n.sync.ownerId === owner)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)))
  const result = $derived(docs.filter((n) => {
    if ((filter === 'todos' && n.kind !== 'todo') || (filter === 'documents' && n.kind === 'todo') || (filter === 'pinned' && !n.visible))
      return false
    return !search || n.title.toLowerCase().includes(search) || n.content.toLowerCase().includes(search)
      || report?.files[n.id]?.toLowerCase().includes(search)
  }))
  const last = $derived(Math.max(0, Math.ceil(result.length / KNOWLEDGE.PAGE_SIZE) - 1))
  const start = $derived(Math.min(page, last) * KNOWLEDGE.PAGE_SIZE)
  const entries = $derived(result.slice(start, start + KNOWLEDGE.PAGE_SIZE))
  const isTodo = $derived(original?.kind === 'todo')
  const cloud = $derived(configStore.config.desktopNotesSyncEnabled && (isTodo || configStore.config.knowledgeSyncEnabled))
  const selected = $derived(original && docs.find(n => n.id === original?.id))
  // 搜索只影响文件列表，不卸载正在编辑的文件或丢弃待办输入框里的草稿。
  const inView = $derived(!!selected)
  const editing = $derived(inView || (!!original && (invalid || failed || composing)))
  const pinned = $derived(selected?.visible && configStore.config.desktopNotesEnabled)
  const missing = $derived(selected && report?.missing.includes(selected.id))
  const removing = $derived(removeId ? docs.find(n => n.id === removeId) : undefined)

  $effect(() => {
    const article = host
    if (article && !source) {
      return watchReadOnly(article, () => {
        if (!invalid && !composing && host === article)
          source = sourceRequired = true
      })
    }
  })

  function alignTitle() {
    const next = titlePrefix(content, title)
    if (prefix !== next) {
      prefix = next
      editorKey++
    }
  }

  function toggleSource() {
    if (source)
      alignTitle()
    sourceRequired = false
    source = !source
  }

  function load(note?: DesktopNote) {
    if (editOwner === owner && note?.id === original?.id && note?.title === title && note?.content === content)
      return
    original = note
    preferences = { ...DEFAULT_DESKTOP_NOTE_TODO_PREFERENCES }
    editOwner = owner
    title = note?.title ?? ''
    content = note?.content ?? ''
    prefix = titlePrefix(content, title)
    if (sourceRequired)
      source = sourceRequired = false
    dirty = failed = invalid = false
    removeId = ''
    editorKey++
  }

  function checkInput() {
    invalid = host?.getAttribute('aria-invalid') === 'true'
  }

  function touch() {
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(() => void persist(), DESKTOP_NOTES.SAVE_DEBOUNCE_MS)
  }

  function edit(text: string) {
    if (content !== text) {
      content = text
      touch()
    }
  }

  function editBody(body: string) {
    const text = withTitlePrefix(prefix, body)
    prefix = text.slice(0, text.length - body.length)
    edit(text)
  }

  async function confirmDelete() {
    const target = removing
    const account = owner
    await flush()
    if (!target || account === undefined || account !== owner || removing?.id !== target.id || busy)
      throw new Error('Delete target changed')
    await notes.deleteNote(target.id)
    if (original?.id === target.id)
      load()
    knowledge.schedule()
  }

  async function flush(commitDraft = true) {
    if (commitDraft && !composing)
      todoEditor?.flushDrafts()
    clearTimeout(timer)
    if (pending)
      await pending
    checkInput()
    if (invalid || composing)
      throw new Error('Document editing is incomplete')
    if (!dirty || !original)
      return
    if (content.length > NOTE_SYNC_LIMITS.MAX_CONTENT_LENGTH)
      throw new Error('Document is too large')
    saving = true
    const save = async () => {
      try {
        while (dirty && original) {
          const previous: DesktopNote = original
          const text = content
          const name = title
          const saved = await notes.saveDocument(previous, name, text, editOwner ?? undefined)
          original = saved
          if (saved.id !== previous.id)
            info = 'quickNotes.conflict'
          dirty = content !== text || title !== name
          failed = false
        }
      }
      catch (error) {
        failed = true
        throw error
      }
      finally {
        saving = false
      }
    }
    pending = save()
    try {
      await pending
    }
    finally {
      pending = undefined
    }
  }

  async function persist() {
    if (composing)
      return
    try {
      await flush(false)
    }
    catch {
      failed = true
    }
  }

  async function run(action?: () => void | Promise<void>) {
    if (busy || owner === undefined)
      return
    busy = true
    info = ''
    try {
      await flush()
      await action?.()
      // 保存或开窗期间连续点选只跟进最后一次。失败时不离开当前草稿。
      while (requested && !knowledge.exiting) {
        await flush()
        const target = requested
        requested = undefined
        if (owner !== target.owner)
          break
        const note = docs.find(n => n.id === target.id)
        if (!note)
          continue
        load(note)
      }
    }
    catch {
      if (dirty)
        failed = true
      else
        info = 'desktopNotes.openError'
    }
    finally {
      requested = undefined
      busy = false
    }
  }

  function choose(note: DesktopNote) {
    if (owner === undefined)
      return
    if (available < 610)
      collapsed = 'first'
    requested = { id: note.id, owner }
    void run()
  }

  function noteActions(note: DesktopNote, add: AddAction) {
    const id = note.id
    const path = report?.files[id]
    const root = report?.root
    add(t('desktopNotes.open'), () => choose(note))
    if (busy || owner === undefined)
      return
    add(t('contextMenu.rename'), () => run(async () => {
      const match = docs.find(n => n.id === id)
      if (!match)
        return
      if (available < 610)
        collapsed = 'first'
      load(match)
      await tick()
      heading?.select()
    }))
    const visible = configStore.config.desktopNotesEnabled && note.visible
    add(t(visible ? 'quickNotes.remove' : 'quickNotes.add'), () => run(async () => {
      const match = docs.find(n => n.id === id)
      if (!match)
        return
      if (visible)
        await notes.closeNoteWindow(id)
      else
        await show(match)
      await notes.flushPersistPublic()
    }))
    if (root && path)
      add(t('contextMenu.path'), () => navigator.clipboard.writeText(root.replace(/[\\/]$/, '') + (root.includes('\\') ? '\\' : '/') + path))
    add(t('common.delete'), () => run(() => {
      removeId = id
    }), true)
  }

  async function show(note: DesktopNote) {
    if (!configStore.config.desktopNotesEnabled)
      await configStore.setDesktopNotesEnabled(true)
    await notes.openNoteWindow(note.id, true)
  }

  async function create(kind: 'markdown' | 'todo' = 'markdown') {
    clearSearch()
    if (available < 610)
      collapsed = 'first'
    filter = kind === 'todo' ? 'todos' : 'all'
    const note = await notes.createNote(kind, { title: '', content: '', visible: false, ownerId: owner ?? undefined })
    load(note)
    await tick()
    heading?.focus()
  }

  async function pin() {
    if (!selected)
      return
    if (pinned)
      await notes.closeNoteWindow(selected.id)
    else
      await show(selected)
    await notes.flushPersistPublic()
  }

  function ask() {
    if (!configStore.config.gatewayEnabled)
      return
    if (content.length + title.length + 6 > WEB_MODELS.maxPrompt) {
      info = 'knowledge.long'
      return
    }
    knowledge.question = [title && !titlePrefix(content, title) ? `# ${title}` : '', content].join('\n\n').trim()
    appState.currentView = 'gateway'
  }

  function move(next: number) {
    removeId = ''
    page = next
    list?.scrollTo({ top: 0 })
  }

  function clearSearch() {
    query = search = ''
    move(0)
  }

  function reveal(note?: DesktopNote) {
    clearSearch()
    filter = 'all'
    collapsed = 'none'
    if (note) {
      const index = docs.findIndex(n => n.id === note.id)
      if (index >= 0) {
        move(Math.floor(index / KNOWLEDGE.PAGE_SIZE))
        choose(note)
      }
    }
  }

  async function refresh() {
    const account = owner
    try {
      await flush()
      if (owner === account)
        await knowledge.refresh(true)
    }
    catch {
      failed = true
    }
  }

  function keepCellVisible() {
    const cell = window.getSelection()?.anchorNode
    const target = (cell instanceof Element ? cell : cell?.parentElement)?.closest('td,th')
    if (!target || !host?.contains(target))
      return
    // 框架先在下一帧刷新选区，再挂载表格工具栏。等工具栏实际挤占高度后再滚动。
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const anchor = window.getSelection()?.anchorNode
      if (!host?.contains(target) || !anchor || !target.contains(anchor))
        return
      const scroll = target.closest('.hai-ai-doc-scroll')
      if (!scroll)
        return
      const bounds = scroll.getBoundingClientRect()
      const rect = target.getBoundingClientRect()
      if (rect.height > bounds.height)
        return
      if (rect.bottom > bounds.bottom - 12)
        scroll.scrollTop += rect.bottom - bounds.bottom + 12
      else if (rect.top < bounds.top + 12)
        scroll.scrollTop -= bounds.top - rect.top + 12
    }))
  }

  function shortcut(event: KeyboardEvent) {
    if (appState.currentView === 'knowledge' && !settings && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void refresh()
    }
  }

  $effect(() => {
    const value = query.trim().toLowerCase()
    const timer = setTimeout(() => {
      search = value
      move(0)
    }, KNOWLEDGE.SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  })

  $effect(() => {
    if (owner === undefined || knowledge.exiting || dirty || invalid || composing || saving || busy)
      return
    const current = selected
    if (!current) {
      const next = entries[0]
      if (next || original)
        untrack(() => load(next))
    }
    else if (current.title !== original?.title || current.content !== original?.content) {
      untrack(() => load(current))
    }
  })

  $effect(() => {
    const target = knowledge.openId
    if (!target || owner === undefined || busy)
      return
    knowledge.openId = ''
    untrack(() => {
      void run(async () => {
        await notes.init(true)
        const match = docs.find(n => n.id === target)
        if (match) {
          reveal(match)
        }
      })
    })
  })

  onMount(() => {
    knowledge.flushEditor = flush
    notes.flushKnowledge = flush
    return () => {
      clearTimeout(timer)
      knowledge.flushEditor = notes.flushKnowledge = undefined
    }
  })
</script>

<svelte:window onkeydown={shortcut} />

<section class='library' bind:clientWidth={available}>
  <SplitPane class='library-split' bind:width bind:collapsed minFirst={218} minSecond={380} breakpoint={0}
    compact={collapsed === 'first' ? 'second' : 'first'} handlePosition='hidden'>
  {#snippet first()}
    <aside>
      <header>
        <strong>{t('knowledge.title')} <small>{result.length}</small></strong>
      </header>
      <div class='create'>
        <button class='primary' data-new disabled={busy || owner === undefined} onclick={() => run(create)}><Plus size={15} />{t('knowledge.newDoc')}</button>
        <button data-todo disabled={busy || owner === undefined} onclick={() => run(() => create('todo'))}><ListChecks size={15} />{t('knowledge.newTodo')}</button>
      </div>
      <div class='search'>
        <Search size={16} />
        <input type='search' bind:value={query} oninput={() => removeId = ''} placeholder={t('knowledge.search')} aria-label={t('knowledge.search')} />
      </div>
      <div class='filters'>
        {#each filters as id (id)}
          <button aria-pressed={filter === id} onclick={() => {
            void run(() => {
              filter = id
              move(0)
              if (!selected || !result.includes(selected))
                load(entries[0])
            })
          }}>{t(`knowledge.${id}`)}</button>
        {/each}
      </div>
      <div class='entries' bind:this={list}>
        {#each entries as n (n.id)}
          {@const tasks = n.kind === 'todo'}
          <button class='entry' use:contextActions={add => noteActions(n, add)} aria-current={selected?.id === n.id} title={report?.files[n.id] || n.title} onclick={() => choose(n)}>
            <span class='line'>{#if tasks}<ListChecks size={16} />{:else}<FileText size={16} />{/if}
              <b>{n.title || (!tasks && n.content.slice(0, 56).replace(/^#+\s*/, '').split('\n')[0]) || t(tasks ? 'desktopNotes.todo.label' : 'desktopNotes.untitled')}</b>
              {#if n.visible}<Pin size={13} />{/if}
              {#if report?.missing.includes(n.id)}<CircleAlert size={14} />{/if}
            </span>
            <span class='sample'>{new Date(n.updatedAt).toLocaleDateString()} · {tasks ? parseDesktopNoteTodos(n.content)[0]?.text || t('desktopNotes.emptyContent') : n.content.slice(titlePrefix(n.content, n.title).length).slice(0, 150).replace(/[#>*`_\n]/g, ' ').trim() || t('desktopNotes.emptyContent')}</span>
          </button>
        {:else}
          <p class='quiet'>{t(query ? 'quickNotes.noResults' : 'knowledge.empty')}</p>
        {/each}
      </div>
      {#if last > 0}
        <div class='pages'>
          <button aria-label={t('knowledge.prev')} disabled={!start} onclick={() => move(Math.min(last, page) - 1)}><ChevronLeft size={16} /></button>
          {Math.min(last, page) + 1} / {last + 1}
          <button aria-label={t('knowledge.next')} disabled={page >= last} onclick={() => move(page + 1)}><ChevronRight size={16} /></button>
        </div>
      {/if}
      <div class='location'>
        <button class='folder' data-location disabled={busy || owner === undefined} title={report?.root || t('knowledge.settings')} onclick={() => run(() => { settings = true })}>
          {#if knowledge.error || report?.blocked}<CircleAlert size={17} />{:else}<FolderOpen size={17} />{/if}
          <span>{report?.root?.split(/[\\/]/).filter(Boolean).pop() || t('knowledge.settings')}</span>
        </button>
        <button data-refresh disabled={knowledge.busy} title={t('knowledge.refresh')} aria-label={t('knowledge.refresh')} onclick={refresh}><RefreshCw size={15} /></button>
      </div>
    </aside>
  {/snippet}
  <div class='paper'>
    <header>
      <button title={t('knowledge.toggle')} aria-label={t('knowledge.toggle')} onclick={() => collapsed = collapsed === 'first' ? 'none' : 'first'}><PanelLeft size={17} /></button>
      <div class='status'>
        {#if saving || dirty}<span>{t('quickNotes.saving')}</span>
        {:else if cloud && notes.session.authenticated}<Cloud size={15} />{t(notes.syncError ? 'quickNotes.syncFailed' : notes.syncing ? 'quickNotes.sync' : selected?.sync.dirty ? 'desktopNotes.sync.pending' : 'desktopNotes.sync.autoSyncSuccess')}
        {:else}<HardDrive size={15} />{t('quickNotes.local')}{/if}
      </div>
      <div class='tools'>
        <button title={t('quickNotes.title')} aria-label={t('quickNotes.title')} onclick={() => run(() => invoke<void>('toggle_quick_notes'))}><NotebookPen size={17} /></button>
        {#if inView && original && owner !== undefined}
          {#if !isTodo}
          <button data-source aria-pressed={source} title={t('knowledge.source')} aria-label={t('knowledge.source')} onclick={() => run(toggleSource)}><CodeXml size={18} /></button>
          {/if}
          <button data-pin aria-pressed={pinned} title={t(pinned ? 'quickNotes.remove' : 'quickNotes.add')} aria-label={t(pinned ? 'quickNotes.remove' : 'quickNotes.add')} onclick={() => run(pin)}>{#if pinned}<PinOff size={16} />{:else}<Pin size={16} />{/if}</button>
          <button data-delete disabled={busy} title={t('common.delete')} aria-label={t('common.delete')} onclick={() => removeId = removeId ? '' : selected?.id ?? ''}><Trash2 size={16} /></button>
          {#if !isTodo && configStore.config.gatewayEnabled}
            <button class='ask' data-ask-ai disabled={!content.trim()} title={t('knowledge.askHint')} onclick={() => run(ask)}><MessagesSquare size={16} />{t('knowledge.ask')}</button>
          {/if}
        {/if}
      </div>
    </header>
    {#if invalid || failed}
      <div class='alert' role='alert'>{t(invalid ? 'quickNotes.invalid' : 'quickNotes.saveFailed')}<button onclick={persist}>{t('common.retry')}</button></div>
    {:else if inView && missing}
      <div class='alert'>{t('knowledge.missing')}<button onclick={() => knowledge.refresh(true, undefined, selected?.id)}>{t('knowledge.restore')}</button></div>
    {:else if knowledge.error || report?.blocked || report?.skipped}
      <div class='alert'>{t(report?.blocked ? 'knowledge.blocked' : knowledge.error ? 'knowledge.error' : 'knowledge.skipped')}<button onclick={() => settings = true}>{t('knowledge.settings')}</button></div>
    {:else if info || knowledge.conflict}
      <div class='alert'>{t(info || 'knowledge.conflict')}
        {#if knowledge.conflict}
          <button onclick={() => {
            const copy = docs.find(n => n.id === knowledge.conflict)
            if (copy)
              reveal(copy)
            knowledge.conflict = ''
          }}>{t('knowledge.view')}</button>
        {/if}
        <button aria-label={t('common.close')} onclick={() => { info = knowledge.conflict = '' }}><X size={15} /></button>
      </div>
    {/if}
    {#if owner === undefined}
      <p class='quiet'>{t('common.loading')}</p>
    {:else if editing && original}
      <input class='name' data-title bind:this={heading} bind:value={title} oninput={(event) => {
        title = event.currentTarget.value
        if (!invalid)
          alignTitle()
        touch()
      }} oncompositionstart={() => composing = true} oncompositionend={() => {
        composing = false
        touch()
      }} maxlength={NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH} aria-label={t('desktopNotes.titlePlaceholder')} placeholder={t('desktopNotes.untitled')} />
      {#if !isTodo && sourceRequired}<small role='status' class='source-hint'>{t('knowledge.sourceHint')}</small>{/if}
      <div class='editor' use:preserveSelection role='group' oncompositionstart={() => composing = true} oncompositionend={() => {
        composing = false
        checkInput()
        touch()
      }}>
        {#if isTodo}
          {#key editorKey}
            <div class='task-editor'>
              <button class='ask' onclick={() => todoEditor?.startEditing()}>{t('desktopNotes.todo.editList')}</button>
              <DesktopNoteTodoEditor bind:this={todoEditor} {content} {preferences} onPreferencesChange={value => preferences = value} onChange={edit} />
            </div>
          {/key}
        {:else if source}
          <textarea data-markdown value={content} oninput={event => edit(event.currentTarget.value)} spellcheck='false' aria-label={t('knowledge.source')} placeholder={t('quickNotes.placeholder')}></textarea>
        {:else}
          {#key editorKey}
            <AiDocumentEditor class='document' size='sm' editable minimap={content.length >= KNOWLEDGE.MINIMAP_MIN_CHARS} showOutline={false} toolbarActions={[]}
              bind:content={() => content.slice(prefix.length), editBody} bind:previewHost={host} sourceKind='markdown' fontSize={16}
              remoteImages={false} allowHtmlTags={false} allowUnsafeCodePreview={false} showRunButton={false}
              onpreviewblur={persist} onpreviewinput={checkInput} onpreviewmouseup={keepCellVisible} />
          {/key}
        {/if}
      </div>
      <footer>
        <span title={report?.root}>{isTodo ? t('knowledge.todos') : report?.files[original.id] || t('knowledge.local')}</span>
        {#if !isTodo}<span>{content.length} {t('knowledge.chars')}</span>{/if}
        <button data-save disabled={invalid} onclick={refresh}><Check size={14} />{t('common.save')}</button>
      </footer>
    {:else if filter !== 'all' || search}
      <div class='empty'>
        <FileText size={34} />
        <h2>{t(entries.length ? 'knowledge.select' : search ? 'quickNotes.noResults' : 'knowledge.empty')}</h2>
        <button class='ask' onclick={() => reveal()}>{t('knowledge.all')}</button>
      </div>
    {:else}
      <div class='empty'>
        <BookOpen size={38} strokeWidth={1.45} />
        <h2>{t('knowledge.title')}</h2>
        <p>{t('knowledge.intro')}</p>
        <div class='tools'>
          <button class='primary' onclick={() => run(create)}><Plus size={16} />{t('knowledge.new')}</button>
          <button class='ask' onclick={() => settings = true}><FolderOpen size={16} />{t('knowledge.settings')}</button>
        </div>
      </div>
    {/if}
  </div>
  </SplitPane>
  {#if removing}
    <DeleteConfirm message={i18n.format(report?.files[removeId] ? 'knowledge.delete' : 'knowledge.deleteLocal', { title: (original?.id === removeId ? title : removing.title) || t('desktopNotes.untitled') })}
      confirm={confirmDelete} close={() => removeId = ''} />
  {/if}
  {#if settings}
    <LibrarySettings close={() => settings = false} />
  {/if}
</section>

<style>
  .library { height:100%; color:var(--text-primary); background:var(--bg-primary); font-size:14px; }
  .library :global(.library-split) { height:100%; }
  .library :global(.library-split > .rail) { background:linear-gradient(90deg,var(--bg-secondary) 50%,var(--bg-primary) 50%); color:var(--text-primary); }
  .source-hint { padding:4px 28px 10px; }
  aside,.paper { display:flex; flex-direction:column; flex:1; min-height:0; min-width:0; }
  aside { background:var(--bg-secondary); }
  header,.line,.search,.filters,.tools,.status,.pages,.location,footer,.alert { display:flex; align-items:center; gap:6px; }
  button { display:inline-flex; gap:6px; align-items:center; justify-content:center; font:inherit; font-size:13px; background:none; border:0; border-radius:8px; color:var(--text-secondary); padding:8px; cursor:pointer; min-width:0; }
  button:disabled { cursor:default; opacity:.5; }
  button:hover:enabled { background:var(--bg-tertiary); color:var(--text-primary); }
  .primary,.primary:hover:enabled { padding:7px 11px; background:var(--accent-color); color:var(--text-on-accent); }
  .primary:hover:enabled { filter:brightness(.94); }
  .tools button[aria-pressed=true],.ask,.ask:hover:enabled { background:var(--accent-soft); color:var(--accent-color); }
  .ask { padding:7px 12px; font-weight:600; }
  header { flex:none; justify-content:space-between; min-height:58px; padding-inline:18px; }
  strong { font-size:16px; }
  small { font-size:12px; font-weight:500; color:var(--text-secondary); padding-left:4px; }
  .paper header { border-bottom:1px solid var(--border-color); }
  .status { font-size:12px; margin-right:auto; color:var(--text-secondary); }
  .search { margin:0 14px; border:1px solid var(--border-color); background:var(--bg-primary); border-radius:9px; padding:0 11px; color:var(--text-tertiary); flex:none; }
  .search:focus-within { border-color:var(--accent-color); }
  input,textarea { min-width:0; color:inherit; font:inherit; background:transparent; border:0; outline:none; }
  input[type=search] { flex:1; font-size:13px; height:35px; color:var(--text-primary); }
  .filters { padding:11px 14px 7px; gap:3px; }
  .filters button { padding:5px 7px; }
  .filters button[aria-pressed=true] { color:var(--accent-color); background:var(--accent-soft); font-weight:600; }
  .entries { flex:1; min-height:0; overflow-y:auto; padding:2px 10px 10px; }
  .entry { flex-direction:column; align-items:stretch; text-align:start; width:100%; padding:13px 12px; gap:7px; border:1px solid transparent; margin-bottom:2px; }
  .entry[aria-current=true],.entry[aria-current=true]:hover { background:var(--bg-primary); border-color:var(--border-color); box-shadow:0 2px 5px #00000005; }
  .entry[aria-current=true] .line,.entry[aria-current=true] b { color:var(--accent-color); }
  b,.sample,.folder span,footer span:first-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  b { flex:1; font-size:14px; color:var(--text-primary); font-weight:550; }
  .sample { font-size:12px; color:var(--text-secondary); }
  .pages { justify-content:space-evenly; font-size:12px; }
  .location,footer { flex:none; min-height:46px; padding:0 12px; font-size:12px; color:var(--text-secondary); border-top:1px solid var(--border-color); }
  .folder { justify-content:start; flex:1; }
  .folder :global(svg) { flex:none; }
  .name { padding:16px 28px 10px; font-size:24px; line-height:1.4; font-weight:650; flex:none; }
  .editor { flex:1; min-height:0; overflow:hidden; }
  .editor :global(.document) { border:none; border-radius:0; box-shadow:none; height:100%; background:var(--bg-primary); }
  .editor :global(.document [role=document]) { max-width:100%; padding:14px 32px 54px; }
  .editor :global(.edit-bar select) { max-width:8em; }
  .task-editor { --note-accent:var(--accent-color); --note-bg:var(--bg-primary); --note-text:var(--text-primary); display:flex; height:100%; flex-direction:column; padding:10px 18px; }
  .task-editor > button { align-self:flex-start; }
  .create { display:flex; align-items:center; gap:4px; margin:0 12px 12px; flex-wrap:wrap; }
  .create button { flex:1; white-space:nowrap; padding-inline:5px; }
  .filters { flex-wrap:wrap; }
  textarea { width:100%; height:100%; resize:none; font:15px/1.9 Consolas,monospace; padding:16px 32px; border-top:1px solid var(--border-color); }
  footer { padding-inline:24px; gap:16px; }
  footer span:first-child { margin-right:auto; min-width:0; }
  footer span:nth-child(2),footer button { white-space:nowrap; flex:none; }
  footer button { color:var(--accent-color); }
  .empty { margin:auto; display:flex; align-items:center; flex-direction:column; text-align:center; gap:12px; padding:20px 34px 86px; max-width:460px; }
  .empty :global(svg) { color:var(--accent-color); }
  .empty .primary :global(svg) { color:inherit; }
  .empty p,.quiet { color:var(--text-secondary); line-height:1.8; margin:0 0 12px; }
  .quiet { padding:32px 12px; text-align:center; }
  h2 { font-size:21px; margin:0; }
  .alert { padding:4px 22px; font-size:13px; color:var(--error-color); background:var(--error-tint); }
  .alert button { color:inherit; white-space:nowrap; flex:none; }
  .empty p { overflow-wrap:anywhere; }
  @media(max-height:720px) {
    header { min-height:46px; }
    .location,footer { min-height:36px; }
    footer { padding-inline:16px; gap:10px; }
    footer button { padding-block:4px; }
    .editor :global(.document .edit-bar) { padding:3px 14px; gap:3px; }
    .editor :global(.document [role=document]) { padding-block:8px 40px; }
    .paper .name { padding-block:8px; font-size:21px; }
  }
  @media(max-width:970px) {
    .tools { gap:1px; }
    .paper header { padding:0 10px; }
    .status { font-size:11px; }
    .name { padding-inline:20px; }
    .editor :global(.document [role=document]) { padding-inline:28px; }
    .editor :global(.edit-bar select) { max-width:6em; }
    .filters { padding-inline:10px; }
  }
</style>
