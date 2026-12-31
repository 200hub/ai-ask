<script lang='ts'>
  import type { DesktopNoteTodo, TodoPlacement } from 'ai-ask-shared/todo'
  import type { TaskChange } from './home'
  import type { LocalNote, NoteDraft } from './library'
  import type { WidgetTarget } from './native'
  import type { Workspace } from './workspace.svelte'
  import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronRight, Cloud, Ellipsis, FileText, GripVertical, ListChecks, NotebookPen, Palette, Plus, Search, Trash2, X } from '@lucide/svelte'
  import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
  import { i18n } from 'ai-ask-shared/i18n'
  import { titlePrefix } from 'ai-ask-shared/note-editor'
  import { getDesktopNoteTodoDepth, getDesktopNoteTodoSiblingIndex, getVisibleDesktopNoteTodos, localTodoDay, parseDesktopNoteTodos, todoDeadlineStatus, todoDropPlacement, todoMovePlan, watchTodoDay } from 'ai-ask-shared/todo'
  import { onMount, tick } from 'svelte'
  import { errorText } from './cloud'
  import { MOBILE } from './constants'
  import { matchingNotes, plainPreview } from './home'
  import { NoteWidgets } from './native'
  import WidgetAppearance from './WidgetAppearance.svelte'
  import { publishWidgets } from './widgetBridge'
  import { widgetPreferences } from './widgetPreferences.svelte'
  import WidgetTask from './WidgetTask.svelte'

  let { workspace, noteId = $bindable(''), writing = $bindable(false), onsync }: { workspace: Workspace, noteId: string, writing: boolean, onsync: () => void } = $props()
  const t = i18n.t
  let today = $state(localTodoDay())
  onMount(() => watchTodoDay((day) => {
    today = day
  }))
  let saving = $state(false)
  let error = $state('')
  const colors = ['sunny', 'mint', 'sky', 'lavender', 'rose', 'slate'] as const
  let titleField = $state<HTMLInputElement>()
  let naming = $state.raw<{ note: LocalNote, owner: string | null }>()
  let editor: HTMLDialogElement
  let options = $state<HTMLDialogElement>()
  let paletteFor = $state('')
  let original = $state.raw<LocalNote>()
  let draft = $state<NoteDraft>({ kind: 'markdown', title: '', content: '', color: 'sunny' })
  let deleting = $state(false)
  let scope: string | null
  let request = $state.raw<WidgetTarget>()
  let sheet = $state<WidgetTask>()
  const hideCompleted = $derived(widgetPreferences.hideCompleted)
  let order = $state<string[]>([])
  let sorting = $state(false)
  let filter = $state<'all' | 'documents' | 'todos'>('all')
  let writer = $state<{ flush: () => Promise<void> }>()
  const filters = ['all', 'documents', 'todos'] as const
  const documentEditor = () => import('./DocumentEditor.svelte')
  let loaded = $state.raw<ReturnType<typeof documentEditor>>()

  function remember(id: string) {
    noteId = id
    localStorage.setItem(`lastDocument.${workspace.scope ?? ''}`, id)
  }

  export function open(id = '', create = false) {
    const match = workspace.library.notes.find(n => n.id === id && n.deleted_at === null)
    if (!match && !create)
      return
    noteId = id
    sorting = false
    if (match?.bounds.kind !== 'todo') {
      if (id)
        remember(id)
      loaded = documentEditor()
      writing = true
    }
  }

  export async function flush() {
    await writer?.flush()
  }

  export async function leave() {
    try {
      await flush()
      writing = false
      noteId = ''
      sorting = false
      await tick()
      return true
    }
    catch {
      return false
    }
  }
  let query = $state('')
  let limit = $state<number>(MOBILE.noteBatchSize)
  let listTop = 0
  let drag = $state.raw<{ pointer: number, note: LocalNote, index: number, owner: string | null }>()
  let drop = $state<{ target: number, placement: TodoPlacement }>()
  let hint = $state('')
  let pinFailed = $state(false)
  let shortcutGuide = $state<HTMLDialogElement>()
  let xiaomi = $state(false)
  let settingsFailed = $state(false)
  const pinTarget = $derived(noteId ? { id: noteId, owner: workspace.scope ?? '' } : undefined)
  let pinRequest = 0
  onMount(() => {
    void NoteWidgets.shortcutPermission().then((permission) => {
      xiaomi = permission.xiaomi
    }).catch(() => {})
  })
  const orderKey = $derived(`noteOrder.${workspace.scope ?? ''}`)
  $effect(() => {
    const stored = localStorage.getItem(orderKey)
    query = ''
    limit = MOBILE.noteBatchSize
    listTop = 0
    sorting = false
    try {
      const ids = JSON.parse(stored ?? '[]')
      order = Array.isArray(ids) ? ids : []
    }
    catch {
      order = []
    }
  })

  export function back() {
    if (options?.open) {
      options?.close()
      return true
    }
    if (paletteFor && paletteFor === noteId) {
      paletteFor = ''
      return true
    }
    if (naming && titleField) {
      titleField.blur()
      return true
    }
    if (!request)
      return false
    sheet?.back()
    return true
  }

  function edit(kind: NoteDraft['kind'], note?: LocalNote, remove = false) {
    original = note
    scope = workspace.scope
    deleting = remove
    error = ''
    draft = { kind, title: note?.title ?? '', content: note?.content ?? '', color: note?.color ?? 'sunny' }
    editor.showModal()
  }

  async function save() {
    if (saving)
      return
    saving = true
    try {
      if (deleting && original) {
        await workspace.deleteNote(original, scope)
        writing = false
        noteId = ''
      }
      else {
        noteId = await workspace.saveNote({ ...draft, visible: false }, scope, original)
      }
      editor.close()
      error = ''
    }
    catch (cause) {
      error = errorText(cause, 'android.saveFailed')
    }
    finally {
      saving = false
    }
  }

  function openTask(note: LocalNote, index = -1) {
    request = { id: note.id, owner: workspace.scope ?? '', version: note.updated_at, action: index < 0 ? 'add' : 'edit', index }
  }

  const ranks = $derived(new Map(order.map((id, index) => [id, index])))
  const libraryNotes = $derived(workspace.library.notes)
  const notes = $derived(libraryNotes.filter(note => note.deleted_at === null).sort((a, b) => (ranks.get(a.id) ?? -1) - (ranks.get(b.id) ?? -1) || b.created_at - a.created_at))
  const selected = $derived(notes.find(note => note.id === noteId))
  const keyword = $derived(query.trim())
  const matches = $derived(matchingNotes(notes, query).filter(note => filter === 'all' || (note.bounds.kind === 'todo') === (filter === 'todos')))

  function loadMore() {
    limit += MOBILE.noteBatchSize
  }

  function observeMore(node: HTMLElement) {
    if (typeof IntersectionObserver === 'undefined')
      return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && node.isConnected)
        loadMore()
    }, { root: node.closest('main'), rootMargin: '0px 0px 320px' })
    observer.observe(node)
    return { destroy: () => observer.disconnect() }
  }

  // 详情与列表共用主滚动容器，返回时沿用此前展开的批次和滚动位置。
  function restoreList(node: HTMLElement) {
    node.closest('main')?.scrollTo(0, listTop)
  }

  function enterNote(event: MouseEvent, id: string) {
    const page = (event.currentTarget as HTMLElement).closest('main')
    listTop = page?.scrollTop ?? 0
    page?.scrollTo(0, 0)
    open(id)
  }

  async function patch(note: LocalNote, fields: { title: string } | { color: LocalNote['color'] }, owner = workspace.scope) {
    error = ''
    try {
      if (note.bounds.kind === 'todo')
        await workspace.patchTodo(note, fields, owner)
      else
        await workspace.saveNoteVersion({ kind: 'markdown', title: note.title, content: note.content, color: note.color, ...fields }, owner, note)
    }
    catch (cause) {
      error = errorText(cause, 'android.saveFailed')
      if ('title' in fields && titleField && selected?.id === note.id && owner === workspace.scope) {
        titleField.value = fields.title
        titleField.focus()
      }
    }
  }

  function finishTitle(input: HTMLInputElement) {
    const editing = naming
    naming = undefined
    if (!editing)
      return
    const title = input.value.trim()
    input.value = title
    if (title !== editing.note.title)
      void patch(editing.note, { title }, editing.owner)
  }

  async function openShortcutSettings() {
    settingsFailed = false
    try {
      await NoteWidgets.shortcutSettings()
    }
    catch {
      settingsFailed = true
    }
  }

  export async function pin(manuallyChecked = false) {
    const target = pinTarget
    if (!target || !selected)
      return
    const requestId = ++pinRequest
    const current = () => requestId === pinRequest && selected?.id === target.id && pinTarget === target
    pinFailed = false
    settingsFailed = false
    try {
      if (!manuallyChecked) {
        const permission = await NoteWidgets.shortcutPermission()
        if (!current())
          return
        if (permission.xiaomi && !permission.confirmed) {
          shortcutGuide?.showModal()
          return
        }
      }
      await publishWidgets(workspace)
      if (current())
        await NoteWidgets.pin(target)
    }
    catch {
      if (current())
        pinFailed = true
    }
  }

  async function showReminders() {
    try {
      const { enabled } = await NoteWidgets.reminders()
      hint = t(enabled ? 'android.notes.enabled' : 'android.notes.permission')
    }
    catch {
      hint = t('android.notes.permission')
    }
  }

  $effect(() => {
    // 账号或便签变化后，关闭上一次添加请求的引导。
    if (pinTarget) {
      const guide = shortcutGuide
      return () => {
        hint = ''
        pinRequest++
        pinFailed = false
        settingsFailed = false
        guide?.close()
        paletteFor = ''
      }
    }
  })

  function moveCard(index: number, offset: number) {
    if (keyword)
      return
    if (index + offset >= limit)
      loadMore()
    const ids = notes.map(note => note.id)
    ids.splice(index + offset, 0, ...ids.splice(index, 1))
    localStorage.setItem(orderKey, JSON.stringify(ids))
    order = ids
  }

  $effect(() => {
    if (request && request.owner !== (workspace.scope ?? ''))
      request = undefined

    if (noteId && !selected && !writing)
      noteId = ''
  })

  function trackDrag(event: PointerEvent, tasks: DesktopNoteTodo[]) {
    if (drag?.pointer !== event.pointerId)
      return
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-task-index]')
    if (!row) {
      drop = undefined
      return
    }
    const target = Number(row.dataset.taskIndex)
    const placement = todoDropPlacement(event.clientY, row.getBoundingClientRect())
    drop = todoMovePlan(tasks, drag.index, target, placement) ? { target, placement } : undefined
    const page = row.closest('.page')
    if (page) {
      const rect = page.getBoundingClientRect()
      if (event.clientY < rect.top + 44 || event.clientY > rect.bottom - 44)
        page.scrollBy(0, event.clientY < rect.top + 44 ? -12 : 12)
    }
  }

  function endDrag() {
    drag = undefined
    drop = undefined
  }

  async function change(note: LocalNote, action: TaskChange) {
    if (saving)
      return
    saving = true
    error = ''
    try {
      await workspace.changeTask(note, action, workspace.scope)
    }
    catch (cause) {
      error = errorText(cause, 'android.saveFailed')
    }
    finally {
      saving = false
    }
  }
</script>

<svelte:document onvisibilitychange={() => {
  // 直接回桌面时 WebView 可能保留输入焦点。
  if (document.hidden && naming)
    titleField?.blur()
}} />

{#snippet checklist(note: LocalNote, tasks: DesktopNoteTodo[], expanded: boolean)}
  {@const rows = getVisibleDesktopNoteTodos(tasks, { sort: 'manual', hideCompleted: hideCompleted && !sorting })}
  <div class='task-list'>
    {#each expanded ? rows : rows.slice(0, 3) as { item: task, index } (index)}
      {@const due = todoDeadlineStatus(task, today)}
      <div class='task' data-task-index={expanded ? index : undefined}
        data-drop={expanded && drop?.target === index ? drop.placement : undefined}
        data-child-label={t('desktopNotes.todo.addChild')} class:done={task.completed} style:--task-depth={Math.min(getDesktopNoteTodoDepth(task), 5)}>
        <input aria-label={task.text} type='checkbox' checked={task.completed} disabled={saving} onchange={(event) => {
          // 原子保存成功后由工作区驱动勾选，失败时保持原样。
          event.currentTarget.checked = task.completed
          void change(note, { action: 'toggle', index })
        }} />
        <button class='task-name' type='button' onclick={event => expanded ? openTask(note, index) : enterNote(event, note.id)}>
          <span>{task.text}</span>
          {#if due}
            <strong class='due-badge' data-tone={due.tone}>{i18n.format(`desktopNotes.todo.due.${due.key}`, { days: due.days })}</strong>
          {/if}
          {#if expanded && (task.priority || task.deadline)}
            <small>{[task.priority && t(`android.notes.priority.${task.priority}`), task.deadline].filter(Boolean).join(' · ')}</small>
          {/if}
        </button>
        {#if expanded && sorting}
          <button class='plain-icon task-grip' type='button' disabled={saving} aria-label={t('desktopNotes.todo.reorder')}
            onpointerdown={(event) => {
              if (!event.isPrimary || event.button !== 0)
                return
              event.currentTarget.setPointerCapture(event.pointerId)
              drag = { pointer: event.pointerId, note, index, owner: workspace.scope }
            }}
            onpointermove={event => trackDrag(event, tasks)}
            onpointerup={(event) => {
              if (drag?.pointer !== event.pointerId)
                return
              if (drop && drag.owner === workspace.scope && drag.note.id === note.id)
                void change(drag.note, { action: 'drop', index: drag.index, ...drop })
              endDrag()
            }}
            onlostpointercapture={endDrag} onpointercancel={endDrag}>
            <GripVertical size={18} />
          </button>
          {#each ['previous', 'next'] as direction (direction)}
            {@const move = direction === 'previous' ? 'previous' : 'next'}
            <button type='button' class='plain-icon' disabled={saving || getDesktopNoteTodoSiblingIndex(tasks, index, move) === null}
              aria-label={t(move === 'previous' ? 'android.notes.up' : 'android.notes.down')}
              onclick={() => change(note, { action: 'move', index, direction: move })}>
              {#if move === 'previous'}<ArrowUp size={17} />{:else}<ArrowDown size={17} />{/if}
            </button>
          {/each}
        {/if}
      </div>
    {:else}
      <p class='field-help'>{t('android.notes.emptyContent')}</p>
    {/each}
    {#if !expanded && rows.length > 3}
      <button type='button' class='text-button more-tasks' onclick={event => enterNote(event, note.id)}>
        {i18n.format('android.notes.viewAll', { count: rows.length })}<ChevronRight size={15} />
      </button>
    {/if}
  </div>
{/snippet}

{#snippet palette(current: LocalNote['color'], choose: (color: LocalNote['color']) => void)}
  <div class='note-colors' role='group' aria-label={t('desktopNotes.changeColor')}>
    {#each colors as color (color)}
      <button type='button' data-color={color} aria-label={t(`desktopNotes.colors.${color}`)}
        aria-pressed={color === current} onclick={() => choose(color)}>
        <span>{#if color === current}<Check size={17} />{/if}</span>
      </button>
    {/each}
  </div>
{/snippet}

<dialog class='note-editor' bind:this={editor} onclose={() => { error = '' }}>
  <form class='form' onsubmit={(event) => {
    event.preventDefault()
    void save()
  }}>
    <h2>{deleting ? t('android.notes.confirmDelete') : t(draft.kind === 'todo' ? 'knowledge.newTodo' : 'knowledge.newDoc')}</h2>
    <div class='note-fields'>
      {#if deleting}
        <p>{draft.title || t('android.notes.untitled')}</p>
      {:else}
        <input placeholder={t('desktopNotes.titlePlaceholder')} maxlength={NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH} bind:value={draft.title} />
        {@render palette(draft.color, (color) => { draft.color = color })}
      {/if}
      {#if error}<p role='alert'>{error}</p>{/if}
    </div>
    <div class='dialog-actions'>
      <button type='button' class='secondary' disabled={saving} onclick={() => editor.close()}>{t('common.cancel')}</button>
      <button type='submit' class={deleting ? 'danger' : 'primary'} disabled={saving}>{t(deleting ? 'common.delete' : 'common.save')}</button>
    </div>
  </form>
</dialog>
{#if request}
  <WidgetTask bind:this={sheet} {request} {workspace} close={() => { request = undefined }} />
{/if}
{#snippet taskControls()}
  <label><input type='checkbox' class='switch' disabled={sorting} checked={hideCompleted && !sorting} onchange={(e) => {
    widgetPreferences.setHideCompleted(e.currentTarget.checked)
  }} />{t('desktopNotes.todo.hideCompleted')}</label>
  <button type='button' class='text-button' disabled={!selected && !sorting && !!keyword} onclick={() => { sorting = !sorting }}>{t(sorting ? 'desktopNotes.todo.finishEditing' : 'desktopNotes.todo.sort')}</button>
{/snippet}
{#if error}<p class='notice error' role='alert'>{error}</p>{/if}
{#if selected}
  {@const todo = selected.bounds.kind === 'todo'}
  {#if pinFailed}
    <div class='field-help' role='status'>
      {t('android.notes.pinFallback')}
      <button type='button' class='text-button' onclick={openShortcutSettings}>{t('android.notes.shortcutSettings')}</button>
      {#if settingsFailed}{t('android.notes.settingsFailed')}{/if}
    </div>
  {/if}
  {#if todo}
    <div class='note-actions detail-tools'>
      <button type='button' class='plain-icon back' aria-label={t('knowledge.title')} onclick={() => leave()}><ArrowLeft size={20} /></button>
      {@render taskControls()}
      <button type='button' class='plain-icon' aria-label={t('android.notes.more')} aria-haspopup='dialog'
        onclick={() => {
          paletteFor = ''
          options?.showModal()
        }}><Ellipsis size={22} /></button>
    </div>
  {/if}
  {#key selected.id}
    <dialog class='note-options' bind:this={shortcutGuide} aria-label={t('android.notes.shortcutPermission')}>
      <div class='note-actions'>
        <h2>{t('android.notes.shortcutPermission')}</h2>
        <button type='button' class='plain-icon' aria-label={t('common.close')} onclick={() => shortcutGuide?.close()}><X size={19} /></button>
      </div>
      <p class='field-help'>{t('android.notes.shortcutGuide')}</p>
      {#if settingsFailed}<p class='field-help' role='alert'>{t('android.notes.settingsFailed')}</p>{/if}
      <div class='note-actions option-footer'>
        <button type='button' class='text-button' onclick={() => {
          shortcutGuide?.close()
          void pin(true)
        }}>{t('android.notes.continuePin')}</button>
        <button type='button' class='primary' onclick={openShortcutSettings}>{t('android.notes.shortcutSettings')}</button>
      </div>
    </dialog>
    <dialog class='note-options' bind:this={options} aria-label={t('android.notes.more')} onclose={() => { hint = '' }}>
      <div class='note-actions'>
        <h2>{t('android.notes.appearance.title')}</h2>
        <button type='button' class='plain-icon' aria-label={t('common.close')} onclick={() => options?.close()}><X size={19} /></button>
      </div>
      {#if !todo}
        {@render palette(selected.color, color => void patch(selected, { color }))}
      {/if}
      <label class='widget-background'>
        <input class='switch' type='checkbox' checked={widgetPreferences.styles.has(selected.id)}
          onchange={event => widgetPreferences.setTransparent(selected.id, event.currentTarget.checked)} />
        {t('android.notes.transparentWidget')}
      </label>
      {#if widgetPreferences.styles.has(selected.id)}
        <WidgetAppearance id={selected.id} />
      {/if}
      {#if xiaomi}
        <button type='button' class='text-button' onclick={openShortcutSettings}>{t('android.notes.shortcutPermission')}<ChevronRight size={16} /></button>
        {#if settingsFailed}<p class='field-help' role='alert'>{t('android.notes.settingsFailed')}</p>{/if}
      {/if}
      {#if hint}<p class='field-help' role='status'>{hint}</p>{/if}
      <div class='note-actions option-footer'>
        {#if todo}
          <button class='text-button' type='button' onclick={showReminders}>{t('android.notes.reminder')}</button>
        {/if}
        <button type='button' class='text-button danger-text' onclick={() => {
          options?.close()
          edit(selected.bounds.kind ?? 'markdown', selected, true)
        }}><Trash2 size={16} />{t('common.delete')}</button>
      </div>
    </dialog>
  {/key}
  {#if todo}
    <article class='card note-detail todo-detail' data-color={selected.color}>
      {#key selected.id}
        <div class='todo-heading'>
          <input class='inline-title' bind:this={titleField} aria-label={t('desktopNotes.titlePlaceholder')}
            placeholder={t('desktopNotes.titlePlaceholder')} maxlength={NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH}
            value={naming?.note.title ?? selected.title} enterkeyhint='done'
            onfocus={() => { naming = { note: selected, owner: workspace.scope } }}
            onblur={event => finishTitle(event.currentTarget)}
            onkeydown={(event) => {
              if (event.isComposing || event.keyCode === 229)
                return
              if (event.key === 'Escape')
                event.currentTarget.value = naming?.note.title ?? selected.title
              if (event.key === 'Enter' || event.key === 'Escape')
                event.currentTarget.blur()
            }} />
          <button type='button' class='plain-icon color-toggle' aria-label={t('desktopNotes.changeColor')}
            aria-expanded={paletteFor === selected.id} onclick={() => { paletteFor = paletteFor === selected.id ? '' : selected.id }}>
            <Palette size={19} />
          </button>
          <button class='text-button add-task' type='button' aria-label={t('android.notes.addTask')} onclick={() => {
            paletteFor = ''
            openTask(selected)
          }}><Plus size={18} /><span>{t('android.notes.addTask')}</span></button>
        </div>
        {#if paletteFor === selected.id}
          {@render palette(selected.color, (color) => {
            paletteFor = ''
            void patch(selected, { color })
          })}
        {/if}
      {/key}
      {@render checklist(selected, parseDesktopNoteTodos(selected.content), true)}
    </article>
  {/if}
{/if}
{#if writing}
  {#await loaded}
    <p role='status'>{t('common.loading')}</p>
  {:then module}
    {#if module}
      <module.default bind:this={writer} {workspace} note={selected} saved={remember} {leave} {pin} more={() => options?.showModal()} />
    {/if}
  {:catch}
    <p role='alert'>{t('errors.loadFailed')}</p>
    <button class='secondary' onclick={() => leave()}>{t('common.back')}</button>
  {/await}
{:else if !selected}
  <section use:restoreList aria-labelledby='notes-title'>
    <div class='section-heading'>
      <h1 id='notes-title'>{t('knowledge.title')}</h1>
      {#if notes.length}<span class='note-count' aria-live='polite'>{matches.length}</span>{/if}
    </div>
    <div class='note-actions create-actions'>
      <button class='primary' type='button' onclick={() => open('', true)}><Plus size={17} />{t('knowledge.newDoc')}</button>
      <button class='secondary' type='button' onclick={() => edit('todo')}><Plus size={17} />{t('knowledge.newTodo')}</button>
    </div>
    {#if notes.length}
      <label class='note-search'>
        <Search size={17} />
        <input type='search' disabled={sorting} bind:value={query} oninput={() => {
          limit = MOBILE.noteBatchSize
          listTop = 0
        }} placeholder={t('knowledge.mobileSearch')} aria-label={t('knowledge.mobileSearch')} />
      </label>
      <div class='note-actions filters'>
        <div class='library-kinds'>
          {#each filters as kind (kind)}
            <button type='button' aria-pressed={filter === kind} onclick={() => {
              filter = kind
              sorting = false
              limit = MOBILE.noteBatchSize
              listTop = 0
            }}>{t(kind === 'all' ? 'knowledge.mobileAll' : kind === 'todos' ? 'knowledge.todos' : 'knowledge.documents')}</button>
          {/each}
        </div>
        {#if filter === 'all'}
          <button type='button' class='text-button' disabled={!!keyword} onclick={() => sorting = !sorting}>{t(sorting ? 'desktopNotes.todo.finishEditing' : 'desktopNotes.todo.sort')}</button>
        {:else if filter === 'todos'}
          <label><input type='checkbox' class='switch' checked={hideCompleted} onchange={event => widgetPreferences.setHideCompleted(event.currentTarget.checked)} />{t('desktopNotes.todo.hideCompleted')}</label>
        {/if}
      </div>
    {/if}
    <div class='notes-list'>
      {#each matches.slice(0, limit) as note, position (note.id)}
        {@const todo = note.bounds.kind === 'todo'}
        {@const tasks = todo ? parseDesktopNoteTodos(note.content) : []}
        <article class='card note-card' data-color={note.color}>
          {#if sorting && !keyword}
            <div class='note-actions'>
              <button type='button' class='text-button' disabled={!position} onclick={() => moveCard(position, -1)}><ArrowUp size={16} />{t('android.notes.up')}</button>
              <button type='button' class='text-button' disabled={position === notes.length - 1} onclick={() => moveCard(position, 1)}><ArrowDown size={16} />{t('android.notes.down')}</button>
            </div>
          {/if}
          <button type='button' class='note-open' onclick={event => enterNote(event, note.id)}>
            <span class='note-mark'>{#if todo}<ListChecks size={19} />{:else}<FileText size={18} />{/if}</span>
            <strong>{note.title || t(todo ? 'android.notes.todo' : 'android.notes.untitled')}</strong>
            {#if todo}
              {@const done = tasks.filter(task => task.completed).length}
              <small class:complete={done === tasks.length && done > 0} aria-label={i18n.format('android.notes.progress', { done, total: tasks.length })}>{done}/{tasks.length}</small>
            {/if}
            <ChevronRight size={17} />
            {#if !todo}
              {@const excerpt = plainPreview(note.content.slice(titlePrefix(note.content, note.title).length))}
              {#if excerpt || !note.content}<span class='note-excerpt'>{excerpt || t('android.notes.emptyContent')}</span>{/if}
            {/if}
          </button>
          {#if todo}
            {@render checklist(note, tasks, false)}
          {/if}
        </article>
      {/each}
      {#if !notes.length}
        <div class='empty-state'>
          <NotebookPen size={32} strokeWidth={1.6} />
          <strong>{t('android.notes.empty')}</strong>
          <p>{t(workspace.account ? 'android.notes.desktopHint' : 'android.notes.loginHint')}</p>
          {#if !workspace.account}
            <button type='button' class='primary' onclick={onsync}><Cloud size={18} />{t('android.notes.connect')}</button>
          {/if}
        </div>
      {:else if !matches.length}
        <p class='empty-state'>{t('knowledge.emptyFilter')}</p>
      {:else if limit < matches.length}
        {#key limit}
          <button use:observeMore type='button' class='text-button note-more' onclick={loadMore}>{t('android.notes.loadMore')}</button>
        {/key}
      {/if}
    </div>
  </section>
{/if}
