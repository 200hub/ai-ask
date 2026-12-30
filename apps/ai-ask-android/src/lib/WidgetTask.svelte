<script lang='ts'>
  import type { DesktopNoteTodoPriority } from 'ai-ask-shared/todo'
  import type { LocalNote } from './library'
  import type { WidgetTarget } from './native'
  import type { Workspace } from './workspace.svelte'
  import { CalendarDays, Check, ChevronDown, Trash2, X } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { getDesktopNoteTodoDepth, getDesktopNoteTodoSubtreeEnd, parseDesktopNoteTodos } from 'ai-ask-shared/todo'
  import { DESKTOP_NOTE_TODO_PRIORITIES } from 'ai-ask-shared/todo-constants'
  import { onMount, untrack } from 'svelte'
  import { errorText } from './cloud'
  import { NoteWidgets } from './native'

  const { request, workspace, close }: { request: WidgetTarget, workspace: Workspace, close: () => void | Promise<void> } = $props()
  const t = i18n.t
  const target = untrack(() => request)
  const note = untrack((): LocalNote | undefined => workspace.library.notes.find(item => item.id === target.id && item.deleted_at === null))
  const scope = target.owner || null
  const items = parseDesktopNoteTodos(note?.content ?? '')
  let adding = $state(target.action === 'add')
  let current = note
  let after: number | undefined
  const item = target.action === 'add' ? undefined : items[target.index]
  const child = items[target.index + 1]
  const hasChildren = item && child && getDesktopNoteTodoDepth(child) > getDesktopNoteTodoDepth(item)
  const valid = note?.bounds.kind === 'todo' && note.updated_at === target.version && scope === untrack(() => workspace.scope)
    && (target.action === 'add' || (item && (target.completed === undefined || target.completed === item.completed)))
  let text = $state(item?.text ?? '')
  let priority = $state<DesktopNoteTodoPriority | undefined>(item?.priority)
  let deadline = $state(item?.deadline ?? '')
  let confirming = $state(false)
  let busy = $state(false)
  let error = $state(valid ? '' : t('android.notes.changed'))
  let input = $state<HTMLInputElement>()
  const direct = target.action === 'toggle'

  onMount(() => {
    if (valid && direct)
      void save()
    else if (adding)
      input?.focus()
  })

  export function back() {
    if (busy)
      return
    if (confirming)
      confirming = false
    else
      void close()
  }

  async function save(continueEditing = false) {
    if (!current || busy || !valid || (continueEditing && !text.trim()))
      return
    busy = true
    error = ''
    const index = target.index
    const fields = { text, priority, deadline: deadline || undefined }
    try {
      if (direct) {
        await workspace.toggleTask(current, index, scope)
      }
      else if (confirming) {
        await workspace.changeTask(current, { action: 'delete', index }, scope)
      }
      else {
        const before = current
        current = await workspace.changeTask(before, adding
          ? { action: 'add', after, ...fields }
          : { action: 'edit', index, ...fields }, scope)
        if (deadline && (adding || deadline !== item?.deadline))
          void NoteWidgets.reminders().catch(() => {})
        if (continueEditing) {
          // 连续输入只继承层级，以下次保存时仍能校验的实际写入版本为准。
          const previous = parseDesktopNoteTodos(before.content)
          after = !adding ? index : after === undefined ? previous.length : getDesktopNoteTodoSubtreeEnd(previous, after)
          adding = true
          text = ''
          priority = undefined
          deadline = ''
          input?.focus()
          return
        }
      }
      await close()
    }
    catch (cause) {
      error = errorText(cause, 'android.saveFailed')
    }
    finally {
      busy = false
    }
  }
</script>

<div class='widget-layer' class:quick={direct && !error} role='dialog' aria-modal='true' aria-labelledby='task-title'>
  {#if !direct || error}
    <form class='widget-sheet' onsubmit={(event) => {
      event.preventDefault()
      void save(!confirming && document.activeElement === input)
    }}>
      <div class='sheet-title'>
        <div>
          <small>{note?.title || t('desktopNotes.todo.label')}</small>
          <h2 id='task-title'>{t(confirming ? 'android.notes.confirmTask' : adding ? 'android.notes.addTask' : 'desktopNotes.todo.edit')}</h2>
        </div>
        <button type='button' class='plain-icon' aria-label={t('android.cancel')} onclick={back}><X size={20} /></button>
      </div>
      {#if error}<p class='notice error' role='alert'>{error}</p>{/if}
      {#if !valid || direct}
        <button type='button' class='secondary full-width' onclick={close}>{t('android.cancel')}</button>
      {:else if confirming}
        <p class='delete-target'>{item?.text}</p>
        {#if hasChildren}<p class='field-help'>{t('android.notes.deleteChildren')}</p>{/if}
        <div class='sheet-actions'>
          <button type='button' class='secondary' onclick={back}>{t('android.cancel')}</button>
          <button type='submit' class='danger' disabled={busy}>{t('android.notes.delete')}</button>
        </div>
      {:else}
        <div class='task-fields'>
          <input enterkeyhint='next' onkeydown={(event) => {
            if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229)
              return
            event.preventDefault()
            if (!event.repeat)
              void save(true)
          }} onbeforeinput={(event) => {
            if (busy)
              event.preventDefault()
          }} class='task-input' bind:this={input} bind:value={text} required autocomplete='off' aria-label={t('android.notes.task')} placeholder={t('android.notes.task')} />
          <fieldset class='priorities'>
            <legend>{t('desktopNotes.todo.priority')}</legend>
            {#each [undefined, ...DESKTOP_NOTE_TODO_PRIORITIES] as level (level)}
              <button type='button' aria-pressed={priority === level} data-priority={level} onclick={() => { priority = level }}>
                {t(`desktopNotes.todo.priorities.${level ?? 'none'}`)}
              </button>
            {/each}
          </fieldset>
          <div class='due'>
            <label><CalendarDays size={17} />{t('desktopNotes.todo.deadline')}
              <span class='date-value'>
                {deadline || t('android.notes.chooseDate')}<ChevronDown size={16} />
                <input type='date' min='0001-01-01' max='9999-12-31' bind:value={deadline} />
              </span>
            </label>
            {#if deadline}
              <button type='button' aria-label={t('desktopNotes.todo.clearDeadline')} class='plain-icon' onclick={() => { deadline = '' }}><X size={16} /></button>
            {/if}
          </div>
        </div>
        <div class='sheet-actions'>
          {#if !adding}
            <button type='button' class='text-button danger-text' disabled={busy} onclick={() => { confirming = true }}><Trash2 size={16} />{t('android.notes.delete')}</button>
          {:else}
            <button type='button' class='text-button' onclick={back}>{t('android.cancel')}</button>
          {/if}
          <button type='button' onclick={() => save()} class='primary' disabled={busy || !text.trim()}><Check size={18} />{t(busy ? 'android.saving' : 'android.save')}</button>
        </div>
      {/if}
    </form>
  {/if}
</div>

<style>
  :global(:root:has(.widget-layer)) { background: transparent; }
  .widget-layer { position: fixed; inset: 0; display: flex; align-items: end; justify-content: center; background: #091c184f; padding: max(10px, var(--safe-area-inset-top, 0px)) 10px max(12px, var(--safe-area-inset-bottom, 0px)); }
  .widget-layer.quick { background: none; }
  .widget-sheet { width: min(100%, 460px); display: grid; gap: var(--hai-spacing-md); padding: 20px; background: var(--surface); border-radius: var(--radius-box); max-height: 100%; overflow: auto; box-shadow: 0 8px 40px #0f241630; }
  .widget-sheet:has(.task-fields) { display: flex; flex-direction: column; overflow: hidden; }
  .task-fields { display: grid; gap: var(--hai-spacing-md); overflow-y: auto; padding: 4px; margin: -4px; }
  .sheet-title, .sheet-actions { flex: none; }
  @media (max-height: 400px) {
    .widget-layer { padding-block: 6px; }
    .widget-sheet { gap: 8px; padding: 10px 14px; }
    .sheet-title small { display: none; }
    .widget-sheet .sheet-actions { padding-top: 6px; }
  }
  .sheet-title, .sheet-actions, .due, .due label { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
  .sheet-title div { overflow: hidden; }
  .sheet-title small { display: block; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; color: var(--muted); margin-bottom: 3px; }
  .sheet-title h2 { font-size: 20px; }
  .sheet-actions { border-top: 1px solid var(--line); padding-top: 12px; flex-wrap: wrap; }
  .sheet-actions button:last-child { min-width: 45%; }
  .task-input, .date-value { width: 100%; min-width: 0; border-radius: var(--radius-field); background: var(--surface-soft); border: 1px solid transparent; padding: 12px; color: var(--ink); }
  .task-input:focus { outline: none; border-color: var(--accent); }
  .priorities { margin: 0; padding: 0; min-width: 0; border: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
  .priorities legend { margin-bottom: 8px; }
  .priorities legend, .due { font-weight: 620; font-size: 14px; }
  .priorities button { border: 1px solid var(--line); border-radius: 12px; background: transparent; color: var(--muted); font-size: 14px; min-height: var(--hai-touch-target-min); padding: 4px; overflow-wrap: anywhere; }
  .priorities button[aria-pressed='true'] { color: var(--accent); border-color: currentColor; background: var(--accent-soft); font-weight: 700; }
  .priorities button[data-priority='high'][aria-pressed='true'] { color: var(--error); background: var(--error-soft); }
  .due label { flex: 1; }
  .date-value { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 4px; flex: 1; margin-left: auto; max-width: 175px; min-height: 44px; }
  .date-value:has(:focus-visible) { border-color: var(--accent); }
  .date-value input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; }
  .delete-target { overflow-wrap: anywhere; font-size: 17px; line-height: 1.45; }
</style>
