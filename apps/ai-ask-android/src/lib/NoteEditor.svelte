<script lang='ts'>
  import type { DesktopNoteTodo, DesktopNoteTodoPriority } from 'ai-ask-shared/todo'
  import type { LocalNote, NoteColor, NoteKind } from './library'
  import type { Workspace } from './workspace.svelte'
  import { ArrowLeft, Check, Plus, Trash2 } from '@lucide/svelte'
  import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
  import { i18n } from 'ai-ask-shared/i18n'
  import { canInsertDesktopNoteSubtask, getDesktopNoteTodoDepth, insertDesktopNoteTodos, parseDesktopNoteTodos, removeDesktopNoteTodo, serializeDesktopNoteTodos } from 'ai-ask-shared/todo'
  import { DESKTOP_NOTE_TODO_PRIORITIES } from 'ai-ask-shared/todo-constants'
  import { tick, untrack } from 'svelte'
  import { errorText } from './cloud'
  import { MOBILE } from './constants'

  interface Task extends DesktopNoteTodo { id: string }
  interface Props {
    workspace: Workspace
    kind: NoteKind
    note?: LocalNote
    scope: string | null
    onclose: () => void
  }
  const { workspace, kind, note, scope, onclose }: Props = $props()
  const original = untrack(() => note)
  const t = i18n.t
  const initialTasks = untrack(() => kind === 'todo' ? parseDesktopNoteTodos(original?.content ?? '') : [])
  let title = $state(original?.title ?? '')
  let markdown = $state(original?.content ?? '')
  let color: NoteColor = $state(original?.color ?? 'sunny')
  let tasks = $state<Task[]>(initialTasks.map(task => ({ ...task, id: crypto.randomUUID() })))
  let preview = $state(false)
  let taskText = $state('')
  let taskInput = $state<HTMLInputElement>()
  let parentId = $state<string>()
  let activeTask = $state<string>()
  let error = $state('')
  let saving = $state(false)
  let dialog = $state<HTMLDialogElement>()
  let dialogMode = $state<'delete' | 'discard'>('discard')

  const content = $derived(kind === 'todo' ? serializeDesktopNoteTodos(tasks) : markdown)
  const initialContent = untrack(() => kind === 'todo' ? serializeDesktopNoteTodos(initialTasks) : (original?.content ?? ''))
  const changed = $derived(title !== (original?.title ?? '') || color !== (original?.color ?? 'sunny') || content !== initialContent || taskText.trim() !== '')

  export function back() {
    if (saving || dialog?.open)
      return
    if (!changed) {
      onclose()
      return
    }
    dialogMode = 'discard'
    dialog?.showModal()
  }

  function addTask() {
    const text = taskText.trim()
    if (!text)
      return
    const parent = parentId ? tasks.findIndex(task => task.id === parentId) : undefined
    const newTask = { id: crypto.randomUUID(), text, completed: false }
    tasks = insertDesktopNoteTodos(tasks, [newTask], parent === -1 ? undefined : parent) as Task[]
    taskText = ''
    parentId = undefined
  }

  async function addSubtask(task: Task) {
    parentId = task.id
    activeTask = undefined
    await tick()
    taskInput?.focus()
    taskInput?.scrollIntoView({ block: 'center' })
  }

  async function save() {
    if (saving)
      return
    addTask()
    if (content.length > NOTE_SYNC_LIMITS.MAX_CONTENT_LENGTH) {
      error = t('android.notes.contentTooLong')
      return
    }
    saving = true
    error = ''
    try {
      await workspace.saveNote({ kind, title, color, content }, scope, original)
      onclose()
    }
    catch (cause) {
      error = errorText(cause, 'android.saveFailed')
    }
    finally { saving = false }
  }

  async function confirm() {
    dialog?.close()
    if (dialogMode === 'discard') {
      onclose()
      return
    }
    if (!original || saving)
      return
    saving = true
    error = ''
    try {
      await workspace.deleteNote(original.id, scope)
      onclose()
    }
    catch (cause) {
      error = errorText(cause, 'android.saveFailed')
    }
    finally { saving = false }
  }
</script>

<section class='note-editor' aria-labelledby='edit-note-title'>
  <button type='button' class='text-button back' onclick={back}><ArrowLeft size={17} />{t('android.tabs.notes')}</button>
  <div class='section-heading'>
    <h1 id='edit-note-title'>{t(kind === 'todo' ? 'android.notes.todo' : 'android.notes.markdown')}</h1>
    {#if original}
      <button type='button' class='icon-button danger-text' aria-label={t('android.notes.delete')} disabled={saving} onclick={() => {
        dialogMode = 'delete'
        dialog?.showModal()
      }}><Trash2 size={19} /></button>
    {/if}
  </div>
  {#if error}<p class='notice error' role='alert'>{error}</p>{/if}

  <div class='card form note-form'>
    <label>{t('android.notes.title')}<input bind:value={title} maxlength={NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH} placeholder={t('android.notes.untitled')} /></label>
    <fieldset class='note-colors'>
      <legend>{t('android.notes.color')}</legend>
      {#each MOBILE.noteColors as item (item)}
        <label data-color={item} class='swatch' title={t(`android.colors.${item}`)}>
          <input type='radio' name='note-color' bind:group={color} value={item} aria-label={t(`android.colors.${item}`)} />
          {#if color === item}<Check size={17} />{/if}
        </label>
      {/each}
    </fieldset>

    {#if kind === 'markdown'}
      <div class='filters editor-mode'>
        <button type='button' class:active={!preview} aria-pressed={!preview} onclick={() => { preview = false }}>{t('android.notes.edit')}</button>
        <button type='button' class:active={preview} aria-pressed={preview} onclick={() => { preview = true }}>{t('android.notes.preview')}</button>
      </div>
      {#if preview}
        <div class='markdown-preview' aria-label={t('android.notes.preview')}>
          {#await import('ai-ask-shared/markdown') then { renderMarkdown }}
            <!-- Hai 的安全解析器过滤 HTML 与链接，外部图片通过替代文本展示。 -->
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            {@html renderMarkdown(markdown)}
          {:catch}
            <p class='notice error' role='alert'>{t('android.loadFailed')}</p>
          {/await}
        </div>
      {:else}
        <textarea aria-label={t('android.notes.content')} placeholder={t('android.notes.content')} bind:value={markdown} maxlength={NOTE_SYNC_LIMITS.MAX_CONTENT_LENGTH} rows='9'></textarea>
      {/if}
    {:else}
      <div class='task-list'>
        {#each tasks as task, index (task.id)}
          <div class='task' style:--task-depth={Math.min(getDesktopNoteTodoDepth(task), 5)}>
            <div class='task-line'>
              <input type='checkbox' aria-label={task.text} bind:checked={task.completed} />
              <button type='button' class='task-title' class:done={task.completed} aria-expanded={activeTask === task.id} onclick={() => { activeTask = activeTask === task.id ? undefined : task.id }}>
                <span>{task.text}</span>
                {#if task.priority || task.deadline}<small>{[task.priority && t(`android.notes.priority.${task.priority}`), task.deadline].filter(Boolean).join(' · ')}</small>{/if}
              </button>
            </div>
            {#if activeTask === task.id}
              <div class='task-details'>
                <label>{t('android.notes.task')}<input value={task.text} onchange={(event) => { task.text = event.currentTarget.value.trim() || task.text }} /></label>
                <div class='task-fields'>
                  <label>{t('android.notes.priority.label')}
                    <select value={task.priority ?? ''} onchange={(event) => { task.priority = (event.currentTarget.value || undefined) as DesktopNoteTodoPriority | undefined }}>
                      <option value=''>{t('android.notes.priority.none')}</option>
                      {#each DESKTOP_NOTE_TODO_PRIORITIES as priority (priority)}
                        <option value={priority}>{t(`android.notes.priority.${priority}`)}</option>
                      {/each}
                    </select>
                  </label>
                  <label>{t('android.notes.deadline')}<input type='date' value={task.deadline ?? ''} onchange={(event) => { task.deadline = event.currentTarget.value || undefined }} /></label>
                </div>
                <div class='row-actions'>
                  {#if canInsertDesktopNoteSubtask(tasks, index)}<button class='text-button' type='button' onclick={() => addSubtask(task)}><Plus size={17} />{t('android.notes.addSubtask')}</button>{/if}
                  <button class='plain-icon danger-text' type='button' aria-label={t('android.notes.removeTask')} onclick={() => {
                    tasks = removeDesktopNoteTodo(tasks, index)
                    activeTask = undefined
                  }}><Trash2 size={17} /></button>
                </div>
              </div>
            {/if}
          </div>
        {/each}
      </div>
      <form class='add-task' onsubmit={(event) => {
        event.preventDefault()
        addTask()
      }}>
        <input bind:this={taskInput} bind:value={taskText} aria-label={t(parentId ? 'android.notes.addSubtask' : 'android.notes.addTask')} placeholder={t(parentId ? 'android.notes.addSubtask' : 'android.notes.addTask')} enterkeyhint='done' />
        <button class='icon-button' aria-label={t('android.notes.addTask')} disabled={!taskText.trim()}><Plus size={21} /></button>
      </form>
    {/if}
  </div>

  <button type='button' class='primary full-width save-note' disabled={saving} onclick={save}><Check size={18} />{t(saving ? 'android.saving' : 'android.save')}</button>

  <dialog bind:this={dialog} aria-labelledby='note-dialog-title'>
    <h2 id='note-dialog-title'>{t(dialogMode === 'delete' ? 'android.notes.confirmDelete' : 'android.notes.confirmDiscard')}</h2>
    <div class='dialog-actions'>
      <button type='button' class='secondary' onclick={() => dialog?.close()}>{t('android.cancel')}</button>
      <button type='button' class='danger' onclick={confirm}>{t(dialogMode === 'delete' ? 'android.notes.delete' : 'android.notes.discard')}</button>
    </div>
  </dialog>
</section>
