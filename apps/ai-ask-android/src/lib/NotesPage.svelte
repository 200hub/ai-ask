<script lang='ts'>
  import type { DesktopNoteTodo, TodoPlacement } from 'ai-ask-shared/todo'
  import type { TaskChange } from './home'
  import type { LocalNote, NoteDraft } from './library'
  import type { WidgetTarget } from './native'
  import type { Workspace } from './workspace.svelte'
  import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronRight, Cloud, FileText, GripVertical, ListChecks, NotebookPen, Pencil, Plus, Trash2 } from '@lucide/svelte'
  import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
  import { i18n } from 'ai-ask-shared/i18n'
  import { getDesktopNoteTodoDepth, getDesktopNoteTodoSiblingIndex, getVisibleDesktopNoteTodos, localTodoDay, parseDesktopNoteTodos, todoDeadlineStatus, todoDropPlacement, todoMovePlan, watchTodoDay } from 'ai-ask-shared/todo'
  import { onMount } from 'svelte'
  import { errorText } from './cloud'
  import { plainPreview } from './home'
  import { NoteWidgets } from './native'
  import WidgetTask from './WidgetTask.svelte'

  let { workspace, noteId = $bindable(''), onsync }: { workspace: Workspace, noteId: string, onsync: () => void } = $props()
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
  let original = $state.raw<LocalNote>()
  let draft = $state<NoteDraft>({ kind: 'markdown', title: '', content: '', color: 'sunny' })
  let deleting = $state(false)
  let scope: string | null
  let request = $state.raw<WidgetTarget>()
  let sheet = $state<WidgetTask>()
  let hideCompleted = $state(localStorage.getItem('hideCompleted') === 'true')
  let order = $state<string[]>([])
  let sorting = $state(false)
  let drag = $state.raw<{ pointer: number, note: LocalNote, index: number, owner: string | null }>()
  let drop = $state<{ target: number, placement: TodoPlacement }>()
  let hint = $state('')
  const orderKey = $derived(`noteOrder.${workspace.scope ?? ''}`)
  $effect(() => {
    const stored = localStorage.getItem(orderKey)
    try {
      const ids = JSON.parse(stored ?? '[]')
      order = Array.isArray(ids) ? ids : []
    }
    catch {
      order = []
    }
  })

  export function back() {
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
      if (deleting && original)
        await workspace.deleteNote(original, scope)
      else
        noteId = await workspace.saveNote({ ...draft }, scope, original)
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

  async function patch(note: LocalNote, fields: { title: string } | { color: LocalNote['color'] }, owner = workspace.scope) {
    error = ''
    try {
      await workspace.patchTodo(note, fields, owner)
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
    // 从卡片直接跳转到另一张便签时不沿用旧操作提示。
    if (noteId)
      return () => { hint = '' }
  })

  function moveCard(index: number, offset: number) {
    const ids = notes.map(note => note.id)
    ids.splice(index + offset, 0, ...ids.splice(index, 1))
    localStorage.setItem(orderKey, JSON.stringify(ids))
    order = ids
  }

  $effect(() => {
    if (request && request.owner !== (workspace.scope ?? ''))
      request = undefined

    if (noteId && !selected)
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
        <button class='task-name' type='button' onclick={() => expanded ? openTask(note, index) : noteId = note.id}>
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
      <button type='button' class='text-button more-tasks' onclick={() => { noteId = note.id }}>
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

<dialog bind:this={editor} onclose={() => { error = '' }}>
  <form class='form' onsubmit={(event) => {
    event.preventDefault()
    void save()
  }}>
    <h2>{deleting ? t('android.notes.confirmDelete') : t(draft.kind === 'todo' ? 'android.notes.todo' : 'android.notes.markdown')}</h2>
    {#if deleting}
      <p>{draft.title || t('android.notes.untitled')}</p>
    {:else}
      <input placeholder={t('desktopNotes.titlePlaceholder')} maxlength={NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH} bind:value={draft.title} />
      {#if draft.kind === 'markdown'}
        <textarea rows='8' placeholder={t('desktopNotes.contentPlaceholder')} maxlength={NOTE_SYNC_LIMITS.MAX_CONTENT_LENGTH} bind:value={draft.content}></textarea>
      {/if}
      {#if draft.kind === 'todo'}
        {@render palette(draft.color, (color) => { draft.color = color })}
      {:else}
        <label>{t('desktopNotes.changeColor')}
          <select bind:value={draft.color}>
            {#each colors as color (color)}
              <option value={color}>{t(`desktopNotes.colors.${color}`)}</option>
            {/each}
          </select>
        </label>
      {/if}
    {/if}
    {#if error}<p role='alert'>{error}</p>{/if}
    <div class='dialog-actions'>
      <button type='button' class='secondary' disabled={saving} onclick={() => editor.close()}>{t('common.cancel')}</button>
      <button type='submit' class={deleting ? 'danger' : 'primary'} disabled={saving}>{t(deleting ? 'common.delete' : 'common.save')}</button>
    </div>
  </form>
</dialog>
{#if request}
  <WidgetTask bind:this={sheet} {request} {workspace} close={() => { request = undefined }} />
{/if}
{#if !selected || selected.bounds.kind === 'todo'}
  <div class='note-actions'>
    <label><input type='checkbox' class='switch' disabled={sorting} checked={hideCompleted && !sorting} onchange={(e) => {
      hideCompleted = e.currentTarget.checked
      localStorage.setItem('hideCompleted', String(hideCompleted))
    }} />{t('desktopNotes.todo.hideCompleted')}</label>
    <button type='button' class='text-button' onclick={() => { sorting = !sorting }}>{t(sorting ? 'desktopNotes.todo.finishEditing' : 'desktopNotes.todo.sort')}</button>
  </div>
{/if}
{#if error}<p class='notice error' role='alert'>{error}</p>{/if}
{#if selected}
  <button type='button' class='text-button back' onclick={() => { noteId = '' }}><ArrowLeft size={17} />{t('android.tabs.notes')}</button>
  <article class='card note-detail' data-color={selected.color}>
    <div class='note-actions'>
      {#if selected.bounds.kind !== 'todo'}
        <button type='button' class='text-button' onclick={() => edit('markdown', selected)}><Pencil size={16} />{t('common.edit')}</button>
      {/if}
      <button type='button' class='text-button' onclick={() => {
        hint = t('android.notes.pinHelp')
        void NoteWidgets.pin({ owner: workspace.scope ?? '', id: selected.id }).catch(() => {
          hint = t('android.notes.pinFallback')
        })
      }}>{t('android.notes.pin')}</button>
      <button type='button' class='plain-icon' aria-label={t('common.delete')} onclick={() => edit(selected.bounds.kind ?? 'markdown', selected, true)}><Trash2 size={18} /></button>
    </div>
    {#if hint}<p class='field-help'>{hint}</p>{/if}
    {#if selected.bounds.kind === 'todo'}
      {#key selected.id}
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
        {@render palette(selected.color, color => patch(selected, { color }))}
      {/key}
      <div class='note-actions'>
        <button class='text-button' type='button' onclick={() => openTask(selected)}><Plus size={17} />{t('android.notes.addTask')}</button>
        <button class='text-button' type='button' onclick={showReminders}>{t('android.notes.reminder')}</button>
      </div>
      {@render checklist(selected, parseDesktopNoteTodos(selected.content), true)}
    {:else}
      <h1>{selected.title || t('android.notes.untitled')}</h1>
      <div class='markdown-preview'>
        {#await import('ai-ask-shared/markdown')}
          <p role='status'>{t('android.loading')}</p>
        {:then { renderMarkdown }}
          <!-- 共享解析器过滤 HTML 和链接，默认不加载外部图片。 -->
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          {@html renderMarkdown(selected.content || t('android.notes.emptyContent'))}
        {:catch}
          <p class='notice error' role='alert'>{t('android.loadFailed')}</p>
        {/await}
      </div>
    {/if}
  </article>
{:else}
  <section aria-labelledby='notes-title'>
    <div class='section-heading'>
      <h1 id='notes-title'>{t('android.tabs.notes')}</h1>
      {#if notes.length}<span class='note-count'>{notes.length}</span>{/if}
    </div>
    <div class='note-actions'>
      <button class='secondary' type='button' onclick={() => edit('markdown')}><Plus size={17} />{t('android.notes.markdown')}</button>
      <button class='secondary' type='button' onclick={() => edit('todo')}><Plus size={17} />{t('android.notes.todo')}</button>
    </div>
    <div class='notes-list'>
      {#each notes as note, position (note.id)}
        {@const todo = note.bounds.kind === 'todo'}
        {@const tasks = todo ? parseDesktopNoteTodos(note.content) : []}
        <article class='card note-card' data-color={note.color}>
          {#if sorting}
            <div class='note-actions'>
              <button type='button' class='text-button' disabled={!position} onclick={() => moveCard(position, -1)}><ArrowUp size={16} />{t('android.notes.up')}</button>
              <button type='button' class='text-button' disabled={position === notes.length - 1} onclick={() => moveCard(position, 1)}><ArrowDown size={16} />{t('android.notes.down')}</button>
            </div>
          {/if}
          <button type='button' class='note-open' onclick={() => { noteId = note.id }}>
            <span class='note-mark'>{#if todo}<ListChecks size={19} />{:else}<FileText size={18} />{/if}</span>
            <strong>{note.title || t(todo ? 'android.notes.todo' : 'android.notes.untitled')}</strong>
            {#if todo}
              {@const done = tasks.filter(task => task.completed).length}
              <small class:complete={done === tasks.length && done > 0} aria-label={i18n.format('android.notes.progress', { done, total: tasks.length })}>{done}/{tasks.length}</small>
            {/if}
            <ChevronRight size={17} />
            {#if !todo}<span class='note-excerpt'>{plainPreview(note.content) || t('android.notes.emptyContent')}</span>{/if}
          </button>
          {#if todo}
            {@render checklist(note, tasks, false)}
          {/if}
        </article>
      {:else}
        <div class='empty-state'>
          <NotebookPen size={32} strokeWidth={1.6} />
          <strong>{t('android.notes.empty')}</strong>
          <p>{t(workspace.account ? 'android.notes.desktopHint' : 'android.notes.loginHint')}</p>
          {#if !workspace.account}
            <button type='button' class='primary' onclick={onsync}><Cloud size={18} />{t('android.notes.connect')}</button>
          {/if}
        </div>
      {/each}
    </div>
  </section>
{/if}
