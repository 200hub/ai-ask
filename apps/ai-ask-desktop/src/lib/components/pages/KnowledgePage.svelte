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
  let remove = $state(false)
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
  const selected = $derived(original && docs.find(n => n.id === original?.id))
  const pinned = $derived(selected?.visible && configStore.config.desktopNotesEnabled)
  const missing = $derived(selected && report?.missing.includes(selected.id))

  function load(note?: DesktopNote) {
    original = note
    editOwner = owner
    title = note?.title ?? ''
    content = note?.content ?? ''
    dirty = failed = invalid = remove = false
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

  async function run(action: () => void | Promise<void>) {
    if (busy || owner === undefined)
      return
    busy = true
    info = ''
    try {
      await flush()
      await action()
    }
    catch {
      if (dirty)
        failed = true
      else
        info = 'desktopNotes.openError'
    }
    finally {
      busy = false
    }
  }

  function choose(note: DesktopNote) {
    void run(async () => {
      if (note.kind === 'todo') {
        await show(note)
        return
      }
      load(notes.getNoteById(note.id) ?? note)
    })
  }

  async function show(note: DesktopNote) {
    if (!configStore.config.desktopNotesEnabled)
      await configStore.setDesktopNotesEnabled(true)
    await notes.openNoteWindow(note.id, true)
  }

  async function create() {
    query = search = ''
    page = 0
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
    if (content.length + title.length + 6 > WEB_MODELS.maxPrompt) {
      info = 'knowledge.long'
      return
    }
    knowledge.question = [title ? `# ${title}` : '', content].join('\n\n').trim()
    appState.currentView = 'gateway'
  }

  function move(next: number) {
    page = next
    list?.scrollTo({ top: 0 })
  }

  async function refresh() {
    await knowledge.refresh(true)
  }

  function shortcut(event: KeyboardEvent) {
    if (appState.currentView === 'knowledge' && !settings && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void run(refresh)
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
      const next = docs.find(n => n.kind !== 'todo')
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
          collapsed = false
          query = search = ''
          filter = 'all'
          load(match)
          move(Math.floor(docs.filter(n => n.kind !== 'todo').indexOf(match) / KNOWLEDGE.PAGE_SIZE))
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
        <strong>{t('knowledge.docs')} <small>{result.length}</small></strong>
        <button class='primary' data-new disabled={busy || owner === undefined} onclick={() => run(create)}><Plus size={16} />{t('knowledge.new')}</button>
      </header>
      <div class='search'>
        <Search size={16} />
        <input type='search' bind:value={query} placeholder={t('knowledge.search')} aria-label={t('knowledge.search')} />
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
        {#each result.slice(start, start + KNOWLEDGE.PAGE_SIZE) as n (n.id)}
          {@const todo = n.kind === 'todo'}
          <button class='entry' aria-current={selected?.id === n.id} title={report?.files[n.id] || n.title} onclick={() => choose(n)}>
            <span class='line'>{#if todo}<ListChecks size={16} />{:else}<FileText size={16} />{/if}
              <b>{n.title || (!todo && n.content.slice(0, 56).replace(/^#+\s*/, '').split('\n')[0]) || t(todo ? 'desktopNotes.todo.label' : 'desktopNotes.untitled')}</b>
              {#if n.visible}<Pin size={13} />{/if}
              {#if report?.missing.includes(n.id)}<CircleAlert size={14} />{/if}
            </span>
            <span class='sample'>{new Date(n.updatedAt).toLocaleDateString()} · {todo ? t('desktopNotes.todo.label') : n.content.slice(0, 150).replace(/[#>*`_\n]/g, ' ').trim() || t('desktopNotes.emptyContent')}</span>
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
        <button data-refresh disabled={knowledge.busy} title={t('knowledge.refresh')} aria-label={t('knowledge.refresh')} onclick={() => run(refresh)}><RefreshCw size={15} /></button>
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
        {#if original && owner !== undefined}
          <button data-source aria-pressed={source} title={t('knowledge.source')} aria-label={t('knowledge.source')} onclick={() => run(() => { source = !source })}><CodeXml size={18} /></button>
          <button data-pin aria-pressed={pinned} title={t(pinned ? 'quickNotes.remove' : 'quickNotes.add')} aria-label={t(pinned ? 'quickNotes.remove' : 'quickNotes.add')} onclick={() => run(pin)}>{#if pinned}<PinOff size={16} />{:else}<Pin size={16} />{/if}</button>
          <button title={t('common.delete')} aria-label={t('common.delete')} onclick={() => remove = !remove}><Trash2 size={16} /></button>
          <button class='ask' disabled={!content.trim()} title={t('knowledge.askHint')} onclick={() => run(ask)}><MessagesSquare size={16} />{t('knowledge.ask')}</button>
        {/if}
      </div>
    </header>
    {#if invalid || failed}
      <div class='alert' role='alert'>{t(invalid ? 'quickNotes.invalid' : 'quickNotes.saveFailed')}<button onclick={persist}>{t('common.retry')}</button></div>
    {:else if remove}
      <div class='alert'>{t('knowledge.delete')}
        <button onclick={() => remove = false}>{t('common.cancel')}</button>
        <button onclick={() => run(async () => {
          if (selected)
            await notes.deleteNote(selected.id)
          load()
        })}>{t('common.delete')}</button>
      </div>
    {:else if missing}
      <div class='alert'>{t('knowledge.missing')}<button onclick={() => knowledge.refresh(true, undefined, selected?.id)}>{t('knowledge.restore')}</button></div>
    {:else if knowledge.error || report?.blocked || report?.skipped}
      <div class='alert'>{t(report?.blocked ? 'knowledge.blocked' : knowledge.error ? 'knowledge.error' : 'knowledge.skipped')}<button onclick={() => settings = true}>{t('knowledge.settings')}</button></div>
    {:else if info || knowledge.conflict}
      <div class='alert'>{t(info || 'knowledge.conflict')}
        {#if knowledge.conflict}
          <button onclick={() => {
            const copy = docs.find(n => n.id === knowledge.conflict)
            if (copy)
              choose(copy)
            knowledge.conflict = ''
          }}>{t('knowledge.view')}</button>
        {/if}
        <button aria-label={t('common.close')} onclick={() => { info = knowledge.conflict = '' }}><X size={15} /></button>
      </div>
    {/if}
    {#if owner === undefined}
      <p class='quiet'>{t('common.loading')}</p>
    {:else if original}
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
            <AiDocumentEditor class='document' size='sm' editable minimap showOutline={false} toolbarActions={[]}
              bind:content={() => content, edit} bind:previewHost={host} sourceKind='markdown' fontSize={16}
              remoteImages={false} allowHtmlTags={false} allowUnsafeCodePreview={false} showRunButton={false}
              onpreviewblur={persist} onpreviewinput={checkInput} />
          {/key}
        {/if}
      </div>
      <footer>
        <span title={report?.root}>{report?.files[original.id] || t('knowledge.local')}</span>
        <span>{content.length} {t('knowledge.chars')}</span>
        <button data-save disabled={saving || invalid} onclick={() => run(refresh)}><Check size={14} />{t('common.save')}</button>
      </footer>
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
  .name { padding:24px 32px 14px; font-size:25px; line-height:1.5; font-weight:650; }
  .editor { flex:1; min-height:0; overflow:hidden; }
  .editor :global(.document) { border:none; border-radius:0; box-shadow:none; height:100%; background:var(--bg-primary); }
  .editor :global(.document [role=document]) { max-width:100%; padding:20px 36px 60px; }
  textarea { width:100%; height:100%; resize:none; font:15px/1.9 Consolas,monospace; padding:16px 32px; border-top:1px solid var(--border-color); }
  footer { padding-inline:24px; gap:16px; }
  footer span:first-child { margin-right:auto; }
  footer button { color:var(--accent-color); }
  .empty { margin:auto; display:flex; align-items:center; flex-direction:column; text-align:center; gap:12px; padding:20px 34px 86px; max-width:460px; }
  .empty :global(svg) { color:var(--accent-color); }
  .empty .primary :global(svg) { color:inherit; }
  .empty p,.quiet { color:var(--text-secondary); line-height:1.8; margin:0 0 12px; }
  .quiet { padding:32px 12px; text-align:center; }
  h2 { font-size:21px; margin:0; }
  .alert { padding:4px 22px; font-size:13px; color:var(--error-color); background:var(--error-tint); }
  .alert button { color:inherit; white-space:nowrap; }
  @media(max-width:970px) {
    .tools { gap:1px; }
    .paper header { padding:0 10px; }
    .status { font-size:11px; }
    .name { padding:18px 20px 11px; }
  }
</style>
