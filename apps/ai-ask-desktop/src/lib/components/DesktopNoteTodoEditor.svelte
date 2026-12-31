<script lang='ts'>
  import type { AddAction } from '$lib/utils/context-actions'
  import type { DesktopNoteTodo, DesktopNoteTodoPreferences } from 'ai-ask-shared/todo'
  import { i18n } from '$lib/i18n'
  import { configStore } from '$lib/stores/config.svelte'
  import {
    DEFAULT_DESKTOP_NOTE_TODO_PREFERENCES,
    DESKTOP_NOTE_TODO_PRIORITIES,
    DESKTOP_NOTE_TODO_SORT_MODES,
  } from '$lib/utils/constants'
  import { contextActions } from '$lib/utils/context-actions'
  import { ArrowDownWideNarrow, CalendarDays, Check, Flag, GripVertical, ListPlus, X } from '@lucide/svelte'
  import {
    canInsertDesktopNoteSubtask,
    getDesktopNoteTodoDepth,
    getDesktopNoteTodoSiblingIndex,
    getDesktopNoteTodoSubtreeEnd,
    getVisibleDesktopNoteTodos,
    insertDesktopNoteTodos,
    localTodoDay,
    moveDesktopNoteTodo,
    parseDesktopNoteTodoDraft,
    parseDesktopNoteTodos,
    removeDesktopNoteTodo,
    serializeDesktopNoteTodos,
    todoDeadlineStatus,
    todoDropPlacement,
    todoMovePlan,
    watchTodoDay,
  } from 'ai-ask-shared/todo'
  import { onMount, tick } from 'svelte'

  type Props = {
    content: string
    onChange: (content: string) => void
    preferences?: DesktopNoteTodoPreferences
    onPreferencesChange?: (preferences: DesktopNoteTodoPreferences) => void
  }

  type MetadataField = 'priority' | 'deadline'
  type Placement = ReturnType<typeof todoDropPlacement>

  const {
    content,
    onChange,
    preferences = DEFAULT_DESKTOP_NOTE_TODO_PREFERENCES,
    onPreferencesChange,
  }: Props = $props()
  const t = i18n.t
  let today = $state(localTodoDay())
  onMount(() => watchTodoDay((day) => {
    today = day
  }))
  const editorId = $props.id()

  let draft = $state('')
  let childDraft = $state('')
  let editing = $state(false)
  let quick = $state<{ index: number, original: DesktopNoteTodo, text: string }>()
  let quickInput = $state<HTMLInputElement>()
  let addChildTo = $state<number | null>(null)
  let sibling = $state(false)
  let childParent: DesktopNoteTodo | undefined
  let viewEditButton = $state<HTMLButtonElement>()
  let newItemInput = $state<HTMLTextAreaElement>()
  let childInput = $state<HTMLTextAreaElement>()
  let listElement = $state<HTMLUListElement>()
  let dateInput = $state<HTMLInputElement>()
  let expanded = $state<{ index: number, field: MetadataField } | null>(null)
  let dragged = $state<{ pointer: number, index: number, content: string, hideCompleted: boolean } | null>(null)
  let dropTarget = $state<{ index: number, placement: Placement } | null>(null)
  const items = $derived(parseDesktopNoteTodos(content).map((item, id) => ({ ...item, id })))
  export function locate(index: number, text: string) {
    if (!Number.isSafeInteger(index) || !items[index] || items[index].text !== text || items[index].completed)
      return
    const row = listElement?.querySelector<HTMLElement>(`[data-task-row="${index}"]`)
    row?.scrollIntoView({ block: 'center' })
    row?.animate([{ backgroundColor: 'var(--note-accent)' }, { backgroundColor: 'transparent' }], 1600)
  }
  const visibleItems = $derived(getVisibleDesktopNoteTodos(items, preferences))
  const visibleIndices = $derived(new Set(visibleItems.map(({ index }) => index)))
  const canReorder = $derived(editing && preferences.sort === 'manual' && visibleItems.length > 1)
  const priorityChoices = [undefined, ...DESKTOP_NOTE_TODO_PRIORITIES] as const
  const activeDrag = $derived(
    canReorder && dragged?.content === content && dragged.hideCompleted === preferences.hideCompleted
      ? dragged
      : null,
  )
  const dateFormatter = $derived(new Intl.DateTimeFormat(configStore.config.locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }))

  export async function startEditing(index?: number) {
    commitQuickEdit()
    editing = true
    await tick()
    const task = index === undefined ? newItemInput : listElement?.querySelector<HTMLInputElement>(`input[data-task-index="${index}"]`)
    task?.focus()
  }

  async function editRow(index: number) {
    const original = items[index]
    quick = { index, original, text: original.text }
    await tick()
    quickInput?.focus()
  }

  function taskActions(index: number, add: AddAction) {
    // 菜单打开期间远端可能重排清单，不能对同一序号下的新任务执行旧操作。
    const snapshot = content
    const task = items[index]
    const action = (key: string, run: () => unknown) => {
      add(t(key), () => {
        if (content === snapshot && visibleIndices.has(index))
          return run()
      })
    }
    action('desktopNotes.todo.edit', () => editing ? startEditing(index) : editRow(index))
    action(task.completed ? 'contextMenu.reopen' : 'contextMenu.complete', () => updateItem(index, { completed: !task.completed }))
    if (canInsertDesktopNoteSubtask(items, index)) {
      action('desktopNotes.todo.addChild', async () => {
        await startEditing(index)
        if (content === snapshot)
          await openChildInput(index)
      })
    }
    for (const field of ['priority', 'deadline'] as const) {
      action(`desktopNotes.todo.${field}`, async () => {
        await startEditing(index)
        if (content === snapshot)
          await toggleMetadata(index, field)
      })
    }
    action('contextMenu.copy', () => navigator.clipboard.writeText(task.text))
  }

  function commitQuickEdit() {
    const change = quick
    quick = undefined
    if (!change || change.text === change.original.text)
      return
    const { index, original, text } = change
    const current = items[index]
    if (current?.text === original.text && current.depth === original.depth) {
      updateItem(index, { text })
      return
    }
    // 远端已改写或移动原行时保留草稿，不能覆盖现在位于这个位置的任务。
    onChange(serializeDesktopNoteTodos([...items, { ...original, text, depth: 0 }]))
  }

  function handleQuickKey(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || (event.key !== 'Enter' && event.key !== 'Escape'))
      return
    event.preventDefault()
    if (event.key === 'Escape')
      quick = undefined
    else
      commitQuickEdit()
  }

  export function finishEditing() {
    // 原生拖拽期间也可能收到鼠标离开事件，需要先完成放置。
    if ((!editing && !quick) || dragged) {
      return
    }
    flushDrafts()
    editing = false
    expanded = null
    endDrag()
  }

  async function finishEditingFromButton() {
    finishEditing()
    await tick()
    viewEditButton?.focus({ preventScroll: true })
  }

  function enterEditOnDoubleClick(event: MouseEvent) {
    if (editing || !(event.target instanceof Element))
      return
    if (event.target.closest('.todo-text'))
      void startEditing(quick?.index)
    else if (!event.target.closest('input, label, button, a, select, textarea'))
      void startEditing()
  }

  function handleViewShortcut(event: KeyboardEvent) {
    if (!editing && !event.isComposing && event.key === 'F2' && !document.querySelector('dialog[open]')) {
      event.preventDefault()
      void startEditing()
    }
  }

  function draftRows(value: string) {
    return value.split('\n').length
  }

  // 同级任务放在整棵子树之后，连续回车时把插入点移到刚写入的最后一项。
  function insertDraft<T extends DesktopNoteTodo>(additions: T[], anchor?: number) {
    if (!sibling || anchor === undefined || !items[anchor] || !additions.length)
      return insertDesktopNoteTodos(items, additions, anchor)
    const end = getDesktopNoteTodoSubtreeEnd(items, anchor)
    const base = getDesktopNoteTodoDepth(items[anchor])
    const rows = additions.map(item => ({ ...item, depth: getDesktopNoteTodoDepth({ depth: base + getDesktopNoteTodoDepth(item) }) }))
    return [...items.slice(0, end), ...rows, ...items.slice(end)]
  }

  function handleAddKeydown(event: KeyboardEvent, parentIndex?: number) {
    if (event.isComposing || event.keyCode === 229) {
      return
    }
    if (event.key === 'Escape' && parentIndex !== undefined) {
      addChildTo = null
      childParent = undefined
      childDraft = ''
      listElement?.querySelector<HTMLButtonElement>(`[data-add-child="${parentIndex}"]`)?.focus()
      return
    }
    if (event.key !== 'Enter' || event.shiftKey) {
      return
    }
    event.preventDefault()
    const additions = parseDesktopNoteTodoDraft(parentIndex === undefined ? draft : childDraft)
    const anchor = parentIndex === undefined ? undefined : draftParentIndex()
    const nextItems = insertDraft(additions, anchor)
    if (nextItems === items) {
      return
    }
    onChange(serializeDesktopNoteTodos(nextItems))
    if (parentIndex === undefined) {
      draft = ''
    }
    else {
      childDraft = ''
      if (sibling && anchor !== undefined) {
        const lastRoot = additions.map(getDesktopNoteTodoDepth).lastIndexOf(0)
        addChildTo = getDesktopNoteTodoSubtreeEnd(items, anchor) + Math.max(0, lastRoot)
        childParent = nextItems[addChildTo]
        void tick().then(() => childInput?.focus())
      }
    }
  }

  function draftParentIndex() {
    const parent = addChildTo ?? undefined
    // 远端替换列表时行号可能移动。无法唯一识别父项时，保留草稿为顶层任务。
    if (parent !== undefined && childParent && (items[parent]?.text !== childParent.text || items[parent]?.depth !== childParent.depth)) {
      const matches = items.filter(item => item.text === childParent?.text && item.depth === childParent?.depth)
      return matches.length === 1 ? matches[0].id : undefined
    }
    return parent
  }

  /** 结构变化前先收起子任务输入框。保留原行编号，让同次点击仍作用于原来的任务。 */
  function takeChildDraft() {
    const additions = parseDesktopNoteTodoDraft(childDraft).map((task, index) => ({ ...task, id: -index - 1 }))
    const parent = draftParentIndex()
    addChildTo = null
    childParent = undefined
    childDraft = ''
    return insertDraft(additions, parent)
  }

  /** 结束编辑或关闭窗口时，将未按回车提交的草稿写入待办列表。 */
  export function flushDrafts() {
    commitQuickEdit()
    let nextItems: DesktopNoteTodo[] = takeChildDraft()
    if (draft.trim()) {
      nextItems = insertDesktopNoteTodos(nextItems, parseDesktopNoteTodoDraft(draft))
      draft = ''
    }
    if (nextItems !== items)
      onChange(serializeDesktopNoteTodos(nextItems))
  }

  async function openChildInput(index: number, sameLevel = false) {
    const wasOpen = !sameLevel && !sibling && addChildTo === index
    const next = takeChildDraft()
    if (next !== items)
      onChange(serializeDesktopNoteTodos(next))
    expanded = null
    sibling = sameLevel
    if (!wasOpen) {
      addChildTo = next.findIndex(item => item.id === index)
      childParent = next[addChildTo]
      await tick()
      childInput?.focus()
    }
  }

  function updateItem(index: number, updates: Partial<DesktopNoteTodo>) {
    if (addChildTo === index)
      childParent = { ...items[index], ...updates }
    onChange(serializeDesktopNoteTodos(items.map((item, position) =>
      position === index ? { ...item, ...updates } : item,
    )))
  }

  function removeItem(index: number) {
    expanded = null
    const next = takeChildDraft()
    onChange(serializeDesktopNoteTodos(removeDesktopNoteTodo(next, next.findIndex(item => item.id === index))))
  }

  function changePreferences(updates: Partial<DesktopNoteTodoPreferences>) {
    expanded = null
    const next = takeChildDraft()
    if (next !== items)
      onChange(serializeDesktopNoteTodos(next))
    endDrag()
    onPreferencesChange?.({ ...preferences, ...updates })
  }

  async function toggleMetadata(index: number, field: MetadataField, event?: MouseEvent) {
    if (expanded?.index === index && expanded.field === field) {
      expanded = null
      return
    }
    expanded = { index, field }
    await tick()
    if (field === 'deadline') {
      dateInput?.focus()
      if (event?.isTrusted && event.detail > 0) {
        showDatePicker()
      }
    }
    else {
      listElement?.querySelector<HTMLButtonElement>('.priority-options button[aria-pressed="true"]')?.focus()
    }
  }

  function showDatePicker() {
    dateInput?.focus()
    try {
      dateInput?.showPicker()
    }
    catch {
      // 系统选择器不可用时仍可直接编辑日期。
    }
  }

  function closeMetadata(event: KeyboardEvent, index: number, field: MetadataField) {
    if (event.key === 'Escape') {
      expanded = null
      focusMetadata(index, field)
    }
  }

  function closeMetadataOnBlur(event: FocusEvent) {
    const nextFocus = event.relatedTarget
    if (!(nextFocus instanceof HTMLElement)
      || !(event.currentTarget instanceof HTMLElement)
      || event.currentTarget.contains(nextFocus)) {
      return
    }
    const sameTrigger = nextFocus.dataset.metadata === expanded?.field
      && nextFocus.dataset.index === String(expanded?.index)
    if (!sameTrigger) {
      expanded = null
    }
  }

  function focusMetadata(index: number, field: MetadataField) {
    listElement?.querySelector<HTMLButtonElement>(`[data-metadata="${field}"][data-index="${index}"]`)?.focus()
  }

  async function updateMetadata(index: number, field: MetadataField, value: string) {
    updateItem(index, field === 'priority'
      ? { priority: DESKTOP_NOTE_TODO_PRIORITIES.find(priority => priority === value) }
      : { deadline: value || undefined })
    expanded = null
    await tick()
    focusMetadata(index, field)
  }

  async function reorder(from: number, to: number, placement: Placement, restoreFocus = false) {
    const reordered = moveDesktopNoteTodo(takeChildDraft(), from, to, placement)
    if (reordered === items) {
      return
    }
    expanded = null
    onChange(serializeDesktopNoteTodos(reordered))
    if (restoreFocus) {
      const index = reordered.findIndex(item => item.id === from)
      await tick()
      listElement?.querySelector<HTMLButtonElement>(`[data-reorder-index="${index}"]`)?.focus()
    }
  }

  function reorderByKeyboard(event: KeyboardEvent, index: number) {
    const direction = event.key === 'ArrowUp' ? 'previous' : event.key === 'ArrowDown' ? 'next' : null
    if (!direction) {
      return
    }
    event.preventDefault()
    let target = getDesktopNoteTodoSiblingIndex(items, index, direction)
    while (target !== null && !visibleIndices.has(target)) {
      target = getDesktopNoteTodoSiblingIndex(items, target, direction)
    }
    if (target !== null) {
      void reorder(index, target, direction === 'previous' ? 'before' : 'after', true)
    }
  }

  function startDrag(event: PointerEvent, index: number) {
    if (!canReorder || !event.isPrimary || event.button !== 0)
      return
    // 捕获指针，避免 WebView2 在文本框上启动系统文本拖放或吞掉松手事件。
    const handle = event.currentTarget as HTMLButtonElement
    handle.setPointerCapture(event.pointerId)
    dragged = { pointer: event.pointerId, index, content, hideCompleted: preferences.hideCompleted }
  }

  function endDrag() {
    dragged = null
    dropTarget = null
  }

  function dragOver(event: PointerEvent) {
    if (!activeDrag || activeDrag.pointer !== event.pointerId || !listElement)
      return
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-task-row]')
    if (!row || !listElement.contains(row)) {
      dropTarget = null
      return
    }
    const index = Number(row.dataset.taskRow)
    const placement = todoDropPlacement(event.clientY, row.getBoundingClientRect())
    dropTarget = todoMovePlan(items, activeDrag.index, index, placement) ? { index, placement } : null
    const editor = listElement.parentElement
    if (editor && event.type === 'pointermove') {
      const rect = editor.getBoundingClientRect()
      if (event.clientY < rect.top + 20 || event.clientY > rect.bottom - 20)
        editor.scrollBy(0, event.clientY < rect.top + 20 ? -8 : 8)
    }
  }

  function dropItem(event: PointerEvent) {
    if (dragged?.pointer !== event.pointerId)
      return
    dragOver(event)
    if (activeDrag && dropTarget)
      void reorder(activeDrag.index, dropTarget.index, dropTarget.placement)
    endDrag()
  }
</script>

<svelte:window onkeydown={handleViewShortcut} />

<div class='todo-editor' class:manual={preferences.sort === 'manual'} role='group' aria-label={t('desktopNotes.todo.label')} data-editing={editing} ondblclick={enterEditOnDoubleClick}>
  {#if editing}
    <div class='todo-controls'>
      <div class='display-options'>
        {#if items.length}
          <label class='sort-control'>
            <ArrowDownWideNarrow size={15} aria-hidden='true' />
            <select
              aria-label={t('desktopNotes.todo.sort')}
              value={preferences.sort}
              onchange={event => changePreferences({
                sort: DESKTOP_NOTE_TODO_SORT_MODES.find(mode => mode === event.currentTarget.value) ?? preferences.sort,
              })}
            >
              {#each DESKTOP_NOTE_TODO_SORT_MODES as sort (sort)}
                <option value={sort}>{t(`desktopNotes.todo.sortModes.${sort}`)}</option>
              {/each}
            </select>
          </label>
          <label class='filter-control'>
            <input
              type='checkbox'
              checked={preferences.hideCompleted}
              onchange={event => changePreferences({ hideCompleted: event.currentTarget.checked })}
            />
            <span>{t('desktopNotes.todo.hideCompleted')}</span>
          </label>
        {/if}
      </div>
      <button
        class='icon-button edit-toggle'
        type='button'
        aria-label={t('desktopNotes.todo.finishEditing')}
        title={t('desktopNotes.todo.finishEditing')}
        onclick={finishEditingFromButton}
      ><Check aria-hidden='true' /></button>
    </div>
  {:else}
    <button
      class='view-edit-shortcut'
      type='button'
      aria-keyshortcuts='Enter F2'
      bind:this={viewEditButton}
      onclick={() => startEditing()}
    >{t('desktopNotes.todo.editList')}</button>
  {/if}

  {#if visibleItems.length}
    <ul class='todo-items' class:editing bind:this={listElement}>
      {#each visibleItems as { item, index, depth } (index)}
        {@const canAddChild = editing && canInsertDesktopNoteSubtask(items, index)}
        <li
          use:contextActions={add => taskActions(index, add)}
          class:completed={item.completed}
          class:dragged={activeDrag?.index === index}
          class:drop-inside={activeDrag && dropTarget?.index === index && dropTarget.placement === 'inside'}
          data-child-label={t('desktopNotes.todo.addChild')}
          class:drop-before={activeDrag && dropTarget?.index === index && dropTarget.placement === 'before'}
          class:drop-after={activeDrag && dropTarget?.index === index && dropTarget.placement === 'after'}
          style:--task-depth={depth}
          data-task-depth={depth}
          data-task-row={index}
        >
          <div class='todo-row'>
            {#if editing && preferences.sort === 'manual'}
              <button
                class='icon-button reorder'
                type='button'
                aria-label={t('desktopNotes.todo.reorder')}
                aria-keyshortcuts='ArrowUp ArrowDown'
                title={t('desktopNotes.todo.reorder')}
                data-reorder-index={index}
                disabled={!canReorder}
                onpointerdown={event => startDrag(event, index)}
                onpointermove={dragOver}
                onpointerup={dropItem}
                onpointercancel={endDrag}
                onlostpointercapture={endDrag}
                onkeydown={event => reorderByKeyboard(event, index)}
              ><GripVertical aria-hidden='true' /></button>
            {/if}
            <input
              type='checkbox'
              aria-label={t('desktopNotes.todo.toggle')}
              title={item.text}
              checked={item.completed}
              onchange={event => updateItem(index, { completed: event.currentTarget.checked })}
            />
            {#if editing}
              <input
                class='todo-text'
                aria-label={t('desktopNotes.todo.edit')}
                title={item.text}
                data-task-index={index}
                value={item.text}
                onkeydown={(event) => {
                  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.shiftKey)
                    return
                  event.preventDefault()
                  if (!event.repeat)
                    void openChildInput(index, true)
                }}
                oninput={event => updateItem(index, { text: event.currentTarget.value })}
              />
              <div class='row-actions'>
                {#if canAddChild}
                  <button
                    class='icon-button'
                    type='button'
                    aria-label={t('desktopNotes.todo.addChild')}
                    title={t('desktopNotes.todo.addChild')}
                    aria-expanded={!sibling && addChildTo === index}
                    data-add-child={index}
                    onclick={() => openChildInput(index)}
                  ><ListPlus aria-hidden='true' /></button>
                {/if}
                <button
                  class='icon-button'
                  type='button'
                  aria-label={t('desktopNotes.todo.priority')}
                  title={t('desktopNotes.todo.priority')}
                  data-metadata='priority'
                  data-index={index}
                  aria-expanded={expanded?.index === index && expanded.field === 'priority'}
                  aria-controls={`${editorId}-details-${index}`}
                  onclick={() => toggleMetadata(index, 'priority')}
                ><Flag aria-hidden='true' /></button>
                <button
                  class='icon-button'
                  type='button'
                  aria-label={t('desktopNotes.todo.deadline')}
                  title={t('desktopNotes.todo.deadline')}
                  data-metadata='deadline'
                  data-index={index}
                  aria-expanded={expanded?.index === index && expanded.field === 'deadline'}
                  aria-controls={`${editorId}-details-${index}`}
                  onclick={event => toggleMetadata(index, 'deadline', event)}
                ><CalendarDays aria-hidden='true' /></button>
                <button
                  class='icon-button remove'
                  type='button'
                  aria-label={t('desktopNotes.todo.remove')}
                  title={t('desktopNotes.todo.remove')}
                  onclick={() => removeItem(index)}
                ><X aria-hidden='true' /></button>
              </div>
            {:else if quick?.index === index}
              <input
                class='todo-text quick-edit'
                aria-label={t('desktopNotes.todo.edit')}
                bind:this={quickInput}
                bind:value={quick.text}
                onblur={commitQuickEdit}
                onkeydown={handleQuickKey}
              />
            {:else}
              <span
                class='todo-text'
                role='button'
                tabindex='0'
                title={item.text}
                onclick={() => editRow(index)}
                onkeydown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    void editRow(index)
                  }
                }}
              >{item.text}</span>
            {/if}
          </div>
          {#if item.priority || item.deadline}
            {@const due = todoDeadlineStatus(item, today)}
            <div class='todo-metadata'>
              {#if due}
                <span class='due-badge' data-tone={due.tone}>{i18n.format(`desktopNotes.todo.due.${due.key}`, { days: due.days })}</span>
              {/if}
              {#if item.priority}
                <span class='metadata-toggle priority' data-priority={item.priority} title={t('desktopNotes.todo.priority')}>
                  <Flag aria-hidden='true' />
                  {t(`desktopNotes.todo.priorities.${item.priority}`)}
                </span>
              {/if}
              {#if item.deadline}
                <span class='metadata-toggle' title={t('desktopNotes.todo.deadline')}>
                  <CalendarDays aria-hidden='true' />
                  <time datetime={item.deadline}>{dateFormatter.format(new Date(item.deadline))}</time>
                </span>
              {/if}
            </div>
          {/if}
          {#if editing}
            <div
              id={`${editorId}-details-${index}`}
              hidden={expanded?.index !== index}
              onfocusout={closeMetadataOnBlur}
            >
              {#if expanded?.index === index}
                {#if expanded.field === 'priority'}
                  <div class='todo-details priority-options' role='group' aria-label={t('desktopNotes.todo.priority')}>
                    {#each priorityChoices as priority (priority)}
                      <button
                        type='button'
                        data-priority={priority}
                        aria-pressed={item.priority === priority}
                        onkeydown={event => closeMetadata(event, index, 'priority')}
                        onclick={() => updateMetadata(index, 'priority', priority ?? '')}
                      >{t(`desktopNotes.todo.priorities.${priority ?? 'none'}`)}</button>
                    {/each}
                  </div>
                {:else}
                  <div class='todo-details'>
                    <input
                      type='date'
                      aria-label={t('desktopNotes.todo.deadline')}
                      bind:this={dateInput}
                      value={item.deadline ?? ''}
                      onkeydown={event => closeMetadata(event, index, 'deadline')}
                      onchange={event => updateMetadata(index, 'deadline', event.currentTarget.value)}
                    />
                    <button
                      class='icon-button'
                      type='button'
                      aria-label={t('desktopNotes.todo.openCalendar')}
                      title={t('desktopNotes.todo.openCalendar')}
                      onclick={showDatePicker}
                    ><CalendarDays aria-hidden='true' /></button>
                    {#if item.deadline}
                      <button
                        class='icon-button'
                        type='button'
                        aria-label={t('desktopNotes.todo.clearDeadline')}
                        title={t('desktopNotes.todo.clearDeadline')}
                        onclick={() => updateMetadata(index, 'deadline', '')}
                      ><X aria-hidden='true' /></button>
                    {/if}
                  </div>
                {/if}
              {/if}
            </div>
            {#if addChildTo === index}
              <textarea
                class='todo-text todo-add' class:child-add={!sibling}
                aria-label={t(sibling ? 'desktopNotes.todo.placeholder' : 'desktopNotes.todo.childPlaceholder')}
                title={t('desktopNotes.todo.addHint')}
                placeholder={t(sibling ? 'desktopNotes.todo.addTask' : 'desktopNotes.todo.addChild')}
                rows={draftRows(childDraft)}
                bind:this={childInput}
                bind:value={childDraft}
                onkeydown={event => handleAddKeydown(event, index)}
              ></textarea>
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
  {:else if !editing}
    <p class='empty-tasks'>{t('desktopNotes.todo.viewEmpty')}</p>
  {/if}
  {#if editing}
    <textarea
      class='todo-text todo-add'
      aria-label={t('desktopNotes.todo.placeholder')}
      title={t('desktopNotes.todo.addHint')}
      placeholder={t('desktopNotes.todo.addTask')}
      rows={draftRows(draft)}
      bind:this={newItemInput}
      bind:value={draft}
      onkeydown={handleAddKeydown}
    ></textarea>
  {/if}
</div>

<style>
  .todo-editor { --task-indent: 0.45rem;
    --branch-padding: 0.25rem;
    --icon-width: 1.45rem;
    --task-controls: 1rem;
    position: relative;
    flex: 1;
    padding: 8px 10px; font-size: 15px; line-height: 1.45;
    overflow: auto;
    min-height: 0;
    color: var(--note-text); }

  .view-edit-shortcut {
    position: absolute;
    width: 1px;
    height: 1px;
    min-height: 0;
    padding: 0;
    border: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .todo-editor:has(.view-edit-shortcut:focus-visible) {
    outline: 2px solid var(--note-accent);
    outline-offset: -2px;
  }

  .todo-items { --todo-row-border: color-mix(in srgb, var(--note-text) 8%, transparent);
    --todo-indent-border: color-mix(in srgb, var(--note-text) 14%, transparent);
    list-style: none;
    padding: 0;
    margin: 0 0 0.5rem; }

  .todo-items.editing {
    --todo-row-border: color-mix(in srgb, var(--note-text) 8%, transparent);
    --todo-indent-border: color-mix(in srgb, var(--note-accent) 32%, transparent);
  }

  .todo-row {
    display: flex;
    align-items: center;
    gap: 0.2rem;
  }

  /* 编辑行与新增框共用文字列，手动排序时才为拖动手柄留位。 */
  .todo-editor.manual {
    --task-controls: var(--icon-width) 1rem;
  }

  .todo-editor[data-editing='true'],
  .editing li,
  .editing .todo-row {
    display: grid;
    grid-template-columns: var(--task-controls) [text] minmax(0, 1fr);
    grid-auto-rows: max-content;
    column-gap: 0.2rem;
  }

  .todo-controls,
  .todo-items,
  .editing li > div {
    grid-column: 1 / -1;
  }

  .editing .todo-row {
    grid-auto-flow: column;
  }

  .editing .todo-row input[type='checkbox'] {
    justify-self: center;
  }

  .todo-items li + li {
    margin-top: 0.125rem;
  }

  .todo-items li {
    position: relative;
    margin-inline-start: calc(var(--task-depth) * var(--task-indent));
    border-bottom: 1px solid var(--todo-row-border);
  }

  .todo-items li:not([data-task-depth='0']) {
    padding-inline-start: var(--branch-padding);
    border-inline-start: 1px solid var(--todo-indent-border);
  }

  .todo-items li.dragged {
    opacity: 0.55;
  }

  .todo-items li.drop-inside {
    outline: 2px solid var(--note-accent);
    outline-offset: -2px;
    border-radius: 0.35rem;
  }

  .drop-inside::after {
    content: attr(data-child-label);
    position: absolute;
    inset: 50% 4px auto auto;
    transform: translateY(-50%);
    background: var(--note-accent);
    color: var(--note-bg, var(--color-base-100));
    padding: 2px 6px;
    font-size: 0.75rem;
    border-radius: 4px;
    pointer-events: none;
  }

  .todo-items li.drop-before::before,
  .todo-items li.drop-after::after {
    content: '';
    position: absolute;
    inset-inline: 0;
    height: 0.13rem;
    background: var(--note-accent);
  }

  .todo-items li.drop-before::before {
    top: 0;
  }

  .todo-items li.drop-after::after {
    bottom: 0;
  }

  .row-actions {
    display: flex;
    color: color-mix(in srgb, var(--note-text) 72%, transparent);
  }

  .editing li:focus-within > .todo-row {
    background: color-mix(in srgb, var(--color-base-100) 44%, transparent);
    border-radius: 0.45rem;
  }

  .row-actions .remove:hover {
    color: var(--error-color);
  }

  @media (hover: hover) {
    .editing li:not(:hover, :focus-within) .row-actions,
    .editing:has(li:hover) li:not(:hover, :has(button:focus-visible)) .row-actions {
      position: absolute;
      right: 0;
      opacity: 0;
      pointer-events: none;
    }

    .editing li:not(:hover, :focus-within) .reorder { opacity: 0.18; }
  }

  .todo-controls { display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.25rem 0.5rem;
    margin-bottom: 0.25rem;
    padding: 4px 6px;
    border-radius: 0.5rem;
    background: color-mix(in srgb, var(--color-base-100) 45%, transparent);
    font-size: 13px; }

  .display-options {
    display: flex;
    flex-wrap: wrap;
    flex: 1;
    align-items: center;
    gap: 0.25rem 0.5rem;
    min-width: 0;
  }

  .todo-controls label {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }

  .sort-control {
    min-width: 0;
  }

  .filter-control {
    white-space: nowrap;
  }

  .filter-control input {
    margin: 0;
  }

  .todo-row input[type='checkbox'] {
    margin-inline: 0.1rem;
  }

  .todo-text { flex: 1;
    min-width: 0;
    min-height: 1.8rem;
    box-sizing: border-box;
    padding: 5px;
    color: inherit;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    font: inherit; }

  span.todo-text {
    cursor: text;
    overflow-wrap: anywhere;
  }

  span.todo-text:hover,
  .quick-edit {
    background: color-mix(in srgb, var(--color-base-100) 40%, transparent);
  }

  .todo-row input.todo-text:focus {
    outline: none;
    border-bottom-color: var(--note-accent);
    text-decoration: none;
    color: var(--note-text);
  }

  .todo-add {
    field-sizing: content;
    display: block;
    grid-column: text / -1;
    justify-self: stretch;
    max-height: 70vh;
    border-radius: 0.5rem;
    padding-block: 0.4rem;
    background: color-mix(in srgb, var(--color-base-100) 32%, transparent);
    overflow: auto;
    resize: none;
  }

  .child-add {
    margin-inline-start: var(--task-indent);
    margin-block-end: 0.35rem;
  }

  /* 只有从根任务进入第一层时才需额外跨过层级线与内边距。 */
  [data-task-depth='0'] > .child-add {
    margin-inline-start: calc(var(--task-indent) + 1px + var(--branch-padding));
  }

  .empty-tasks {
    color: color-mix(in srgb, var(--note-text) 70%, transparent);
    font-size: 0.875rem;
    text-align: center;
    margin: 1.35rem 0;
  }

  .todo-text::placeholder {
    color: color-mix(in srgb, var(--note-text) 65%, transparent);
  }

  .completed .todo-text { color: color-mix(in srgb, var(--note-text) 63%, transparent);
    text-decoration: line-through; }

  input[type='checkbox'] {
    accent-color: var(--note-accent);
  }

  button {
    min-height: 1.8rem;
    padding: 0.2rem 0.4rem;
    border: 1px solid transparent;
    border-radius: 0.25rem;
    color: inherit;
    background: transparent;
    font: inherit;
    cursor: pointer;
  }

  button:enabled:hover {
    background: color-mix(in srgb, var(--note-accent) 14%, transparent);
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .todo-text:focus-visible,
  .todo-controls select:focus-visible,
  .todo-details input:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--note-accent);
    outline-offset: -1px;
  }

  .icon-button {
    display: grid;
    flex: 0 0 var(--icon-width);
    place-items: center;
    padding: 0;
  }

  .icon-button :global(svg),
  .metadata-toggle :global(svg) {
    width: 0.9rem;
    height: 0.9rem;
  }

  .reorder:enabled {
    touch-action: none;
    user-select: none;
    cursor: grab;
  }

  .dragged .reorder {
    cursor: grabbing;
  }

  .row-actions [aria-expanded='true'] {
    background: color-mix(in srgb, var(--note-accent) 24%, transparent);
  }

  .due-badge { display: inline-block; border-radius: 5px; padding: 2px 6px; font-size: 12px; line-height: 1.45; font-weight: 600; }
  .due-badge[data-tone='soon'] { color: #783c00; background: #ffe3a6; font-weight: 750; }
  .due-badge[data-tone='overdue'] { color: #a11620; background: #ffdedf; font-weight: 800; }

  .todo-metadata {
    display: flex;
    flex-wrap: wrap;
    gap: 0.15rem 0.25rem;
    margin: 0 0 0.25rem 1.35rem;
    font-size: 0.75rem;
  }

  li:has(.reorder) .todo-metadata {
    margin-inline-start: 3rem;
  }

  .metadata-toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    min-height: 1.25rem;
    padding: 0.05rem 0.25rem;
  }

  .priority[data-priority='high'] {
    color: color-mix(in srgb, var(--error-color) 55%, var(--note-text));
    font-weight: 600;
  }

  .todo-details {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 0.35rem;
    margin: 0 0 0.4rem 1.35rem;
    padding: 0.35rem;
    border-radius: 0.25rem;
    background: color-mix(in srgb, var(--note-accent) 10%, transparent);
  }

  .todo-details input {
    flex: 1;
    min-width: 0;
  }

  .priority-options {
    align-items: center;
    gap: 0.2rem;
    font-size: 0.75rem;
  }

  .priority-options button {
    min-height: 1.5rem;
  }

  .priority-options button[aria-pressed='true'] {
    background: color-mix(in srgb, var(--note-accent) 24%, transparent);
  }

  .todo-controls select,
  .todo-details input {
    box-sizing: border-box;
    width: 100%;
    min-height: 1.8rem;
    padding: 0.15rem;
    border: 1px solid color-mix(in srgb, var(--note-accent) 50%, transparent);
    border-radius: 0.25rem;
    background: var(--note-bg);
    color: inherit;
    font: inherit;
  }

  .todo-details input::-webkit-calendar-picker-indicator {
    display: none;
  }

  .todo-controls select {
    width: auto;
    border: none;
    background: transparent;
    min-height: 1.45rem;
    max-width: 100%;
  }
  .todo-row:focus-within { background: rgb(255 255 255 / 26%); border-radius: var(--radius-field); }
  .todo-metadata { font-variant-numeric: tabular-nums; }
  .todo-row input[type='checkbox'] { accent-color: var(--note-text); }
</style>
