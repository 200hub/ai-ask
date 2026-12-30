<script lang='ts'>
  import type { DesktopNote } from '$lib/types/desktop-note'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { desktopNotesStore as notes } from '$lib/stores/desktop-notes.svelte'
  import { knowledge } from '$lib/stores/knowledge.svelte'
  import { DESKTOP_NOTES, KNOWLEDGE, WEB_MODELS } from '$lib/utils/constants'
  import { AiDocumentEditor } from '@h-ai/ui/components/scenes/ai/index'
  import { BookOpen, Check, ChevronLeft, ChevronRight, CircleAlert, Cloud, CodeXml, FileText, FolderOpen, HardDrive, ListChecks, MessagesSquare, NotebookPen, PanelLeft, Pin, PinOff, Plus, RefreshCw, Search, Trash2, X } from '@lucide/svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
  import { parseDesktopNoteTodos } from 'ai-ask-shared/todo'
  import { onMount, tick, untrack } from 'svelte'
  import LibrarySettings from './LibrarySettings.svelte'

  const t = i18n.t
  const filters = ['all', 'pinned', 'todos'] as const
  const owner = $derived(notes.quickNotesOwner)
  const report = $derived(knowledge.report)
  const cloud = $derived(configStore.config.desktopNotesSyncEnabled && configStore.config.knowledgeSyncEnabled)
  let filter = $state<typeof filters[number]>('all')
  let collapsed = $state(false)
  let query = $state('')
  let search = $state('')
  let page = $state(0)
  let settings = $state(false)
  let removeId = $state('')
  let todoId = $state('')
  let requested: { id: string, owner: string | null } | undefined
  let source = $state(false)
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
    if (filter === 'todos' ? n.kind !== 'todo' : n.kind === 'todo' || (filter === 'pinned' && !n.visible))
      return false
    return !search || n.title.toLowerCase().includes(search) || n.content.toLowerCase().includes(search)
      || report?.files[n.id]?.toLowerCase().includes(search)
  }))
  const last = $derived(Math.max(0, Math.ceil(result.length / KNOWLEDGE.PAGE_SIZE) - 1))
  const start = $derived(Math.min(page, last) * KNOWLEDGE.PAGE_SIZE)
  const entries = $derived(result.slice(start, start + KNOWLEDGE.PAGE_SIZE))
  const tasks = $derived(filter === 'todos')
  const todo = $derived(tasks ? entries.find(n => n.id === todoId) ?? entries[0] : undefined)
  const items = $derived(todo ? parseDesktopNoteTodos(todo.content) : [])
  const selected = $derived(original && docs.find(n => n.id === original?.id))
  // 翻页和批量导入只改变可见的那一页，不能因此卸载仍匹配当前筛选的编辑器。
  const inView = $derived(!tasks && !!selected && result.includes(selected))
  const editing = $derived(inView || (!!original && (invalid || failed || composing)))
  const pinned = $derived(selected?.visible && configStore.config.desktopNotesEnabled)
  const missing = $derived(selected && report?.missing.includes(selected.id))

  function load(note?: DesktopNote) {
    if (editOwner === owner && note?.id === original?.id && note?.title === title && note?.content === content)
      return
    original = note
    editOwner = owner
    title = note?.title ?? ''
    content = note?.content ?? ''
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

  async function flush() {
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
          const saved = await notes.saveQuickNote(previous, name, text, editOwner ?? undefined)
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
      await flush()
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
        if (note.kind === 'todo') {
          todoId = note.id
          await show(note)
        }
        else {
          load(note)
        }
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
    requested = { id: note.id, owner }
    void run()
  }

  async function show(note: DesktopNote) {
    if (!configStore.config.desktopNotesEnabled)
      await configStore.setDesktopNotesEnabled(true)
    await notes.openNoteWindow(note.id, true)
  }

  async function create() {
    clearSearch()
    if (tasks) {
      const note = await notes.createNote('todo')
      todoId = note.id
      await show(note)
      return
    }
    filter = 'all'
    const note = await notes.saveQuickNote(undefined, '', '', owner ?? undefined)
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
    knowledge.question = [title ? `# ${title}` : '', content].join('\n\n').trim()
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
    collapsed = false
    if (note) {
      const index = docs.filter(n => n.kind !== 'todo').findIndex(n => n.id === note.id)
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
      const next = !tasks ? entries[0] : undefined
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
        const match = docs.find(n => n.id === target && n.kind !== 'todo')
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

<section class='library' class:collapsed>
  {#if !collapsed}
    <aside>
      <header>
        <strong>{t(tasks ? 'knowledge.todos' : 'knowledge.docs')} <small>{result.length}</small></strong>
        <button class='primary' data-new disabled={busy || owner === undefined} title={t(tasks ? 'desktopNotes.todo.create' : 'knowledge.new')} onclick={() => run(create)}><Plus size={16} />{t('knowledge.new')}</button>
      </header>
      <div class='search'>
        <Search size={16} />
        <input type='search' bind:value={query} oninput={() => removeId = ''} placeholder={t('knowledge.search')} aria-label={t('knowledge.search')} />
      </div>
      <div class='filters'>
        {#each filters as id (id)}
          <button aria-pressed={filter === id} onclick={() => {
            filter = id
            move(0)
          }}>{t(`knowledge.${id}`)}</button>
        {/each}
      </div>
      <div class='entries' bind:this={list}>
        {#each entries as n (n.id)}
          <button class='entry' aria-current={(tasks ? todo : selected)?.id === n.id} title={report?.files[n.id] || n.title} onclick={() => choose(n)}>
            <span class='line'>{#if tasks}<ListChecks size={16} />{:else}<FileText size={16} />{/if}
              <b>{n.title || (!tasks && n.content.slice(0, 56).replace(/^#+\s*/, '').split('\n')[0]) || t(tasks ? 'desktopNotes.todo.label' : 'desktopNotes.untitled')}</b>
              {#if n.visible}<Pin size={13} />{/if}
              {#if report?.missing.includes(n.id)}<CircleAlert size={14} />{/if}
            </span>
            <span class='sample'>{new Date(n.updatedAt).toLocaleDateString()} · {tasks ? parseDesktopNoteTodos(n.content)[0]?.text || t('desktopNotes.emptyContent') : n.content.slice(0, 150).replace(/[#>*`_\n]/g, ' ').trim() || t('desktopNotes.emptyContent')}</span>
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
  {/if}
  <div class='paper'>
    <header>
      <button title={t('knowledge.toggle')} aria-label={t('knowledge.toggle')} onclick={() => collapsed = !collapsed}><PanelLeft size={17} /></button>
      <div class='status'>
        {#if saving || dirty}<span>{t('quickNotes.saving')}</span>
        {:else if cloud && notes.session.authenticated}<Cloud size={15} />{t(notes.syncError ? 'quickNotes.syncFailed' : notes.syncing ? 'quickNotes.sync' : selected?.sync.dirty ? 'desktopNotes.sync.pending' : 'desktopNotes.sync.autoSyncSuccess')}
        {:else}<HardDrive size={15} />{t('quickNotes.local')}{/if}
      </div>
      <div class='tools'>
        <button title={t('quickNotes.title')} aria-label={t('quickNotes.title')} onclick={() => run(() => invoke<void>('toggle_quick_notes'))}><NotebookPen size={17} /></button>
        {#if inView && original && owner !== undefined}
          <button data-source aria-pressed={source} title={t('knowledge.source')} aria-label={t('knowledge.source')} onclick={() => run(() => { source = !source })}><CodeXml size={18} /></button>
          <button data-pin aria-pressed={pinned} title={t(pinned ? 'quickNotes.remove' : 'quickNotes.add')} aria-label={t(pinned ? 'quickNotes.remove' : 'quickNotes.add')} onclick={() => run(pin)}>{#if pinned}<PinOff size={16} />{:else}<Pin size={16} />{/if}</button>
          <button data-delete disabled={busy} title={t('common.delete')} aria-label={t('common.delete')} onclick={() => removeId = removeId ? '' : selected?.id ?? ''}><Trash2 size={16} /></button>
          {#if configStore.config.gatewayEnabled}
            <button class='ask' data-ask-ai disabled={!content.trim()} title={t('knowledge.askHint')} onclick={() => run(ask)}><MessagesSquare size={16} />{t('knowledge.ask')}</button>
          {/if}
        {/if}
      </div>
    </header>
    {#if invalid || failed}
      <div class='alert' role='alert'>{t(invalid ? 'quickNotes.invalid' : 'quickNotes.saveFailed')}<button onclick={persist}>{t('common.retry')}</button></div>
    {:else if inView && removeId && selected?.id === removeId}
      <div class='alert'><span>{i18n.format('knowledge.delete', { title: title || t('desktopNotes.untitled') })}</span>
        <button onclick={() => removeId = ''}>{t('common.cancel')}</button>
        <button onclick={() => run(async () => {
          if (!inView || selected?.id !== removeId)
            return
          await notes.deleteNote(removeId)
          load()
        })}>{t('common.delete')}</button>
      </div>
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
      <input class='name' data-title bind:this={heading} bind:value={title} oninput={touch} maxlength={NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH} aria-label={t('desktopNotes.titlePlaceholder')} placeholder={t('desktopNotes.untitled')} />
      <div class='editor' role='group' oncompositionstart={() => composing = true} oncompositionend={() => {
        composing = false
        checkInput()
        touch()
      }}>
        {#if source}
          <textarea data-markdown value={content} oninput={event => edit(event.currentTarget.value)} spellcheck='false' aria-label={t('knowledge.source')} placeholder={t('quickNotes.placeholder')}></textarea>
        {:else}
          {#key editorKey}
            <AiDocumentEditor class='document' size='sm' editable minimap={content.length >= KNOWLEDGE.MINIMAP_MIN_CHARS} showOutline={false} toolbarActions={[]}
              bind:content={() => content, edit} bind:previewHost={host} sourceKind='markdown' fontSize={16}
              remoteImages={false} allowHtmlTags={false} allowUnsafeCodePreview={false} showRunButton={false}
              onpreviewblur={persist} onpreviewinput={checkInput} onpreviewmouseup={keepCellVisible} />
          {/key}
        {/if}
      </div>
      <footer>
        <span title={report?.root}>{report?.files[original.id] || t('knowledge.local')}</span>
        <span>{content.length} {t('knowledge.chars')}</span>
        <button data-save disabled={invalid} onclick={refresh}><Check size={14} />{t('common.save')}</button>
      </footer>
    {:else if tasks && todo}
      <div class='task-preview'>
        <h2>{todo.title || t('desktopNotes.todo.label')}</h2>
        <button class='primary' disabled={busy} onclick={() => todo && choose(todo)}>{t('desktopNotes.open')}</button>
        {#each items as item, index (index)}
          <p class:done={item.completed}>
            <span>{#if item.completed}<Check size={14} />{/if}</span>{item.text}
          </p>
        {:else}
          <p class='quiet'>{t('desktopNotes.emptyContent')}</p>
        {/each}
      </div>
    {:else if tasks || filter !== 'all' || search || selected}
      <div class='empty'>
        {#if tasks}<ListChecks size={34} />{:else}<FileText size={34} />{/if}
        <h2>{t(entries.length ? 'knowledge.select' : search ? 'quickNotes.noResults' : 'knowledge.empty')}</h2>
        {#if tasks}
          <button class='primary' disabled={busy} onclick={() => run(create)}>{t('desktopNotes.todo.create')}</button>
        {:else if selected}
          <p>{i18n.format('knowledge.filtered', { title: title || t('desktopNotes.untitled') })}</p>
          <button class='ask' onclick={() => reveal(selected)}>{t('knowledge.return')}</button>
        {:else}
          <button class='ask' onclick={() => reveal()}>{t('knowledge.all')}</button>
        {/if}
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
  {#if settings}
    <LibrarySettings close={() => settings = false} />
  {/if}
</section>

<style>
  .library { display:grid; grid-template-columns:clamp(230px,24vw,320px) minmax(0,1fr); height:100%; color:var(--text-primary); background:var(--bg-primary); font-size:14px; }
  .collapsed { grid-template-columns:minmax(0,1fr); }
  aside,.paper { display:flex; flex-direction:column; min-height:0; min-width:0; }
  aside { background:var(--bg-secondary); border-right:1px solid var(--border-color); }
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
  .filters button { padding:5px 10px; }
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
  .task-preview { overflow:auto; padding:24px 30px; }
  .task-preview h2 { overflow-wrap:anywhere; margin-bottom:14px; }
  .task-preview .primary { margin-bottom:16px; }
  .task-preview p { display:flex; align-items:center; gap:10px; overflow-wrap:anywhere; padding:12px 0; border-top:1px solid var(--border-color); }
  .task-preview p span { flex:none; width:16px; height:16px; border:1px solid var(--border-color); border-radius:4px; }
  .task-preview .done { color:var(--text-secondary); text-decoration:line-through; }
  .task-preview .done span { background:var(--accent-color); color:var(--text-on-accent); }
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
  .alert span,.empty p { overflow-wrap:anywhere; }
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
