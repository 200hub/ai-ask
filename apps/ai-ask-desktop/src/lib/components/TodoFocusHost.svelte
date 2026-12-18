<script lang='ts'>
  import type { FocusCandidate, FocusView } from '$lib/utils/todo-focus'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { desktopNotesStore } from '$lib/stores/desktop-notes.svelte'
  import { displayKey, displayOptions } from '$lib/stores/note-display.svelte'
  import { DESKTOP_NOTES, TODO_FOCUS } from '$lib/utils/constants'
  import { logger } from '$lib/utils/logger'
  import { focusCandidates } from '$lib/utils/todo-focus'
  import { invoke } from '@tauri-apps/api/core'
  import { emitTo, listen } from '@tauri-apps/api/event'
  import { localTodoDay, watchTodoDay } from 'ai-ask-shared/todo'
  import { onDestroy, onMount, untrack } from 'svelte'

  const t = i18n.t
  const owner = $derived(desktopNotesStore.displayOwner)
  const options = $derived(displayOptions.value)
  let today = $state(localTodoDay())
  let selection = $state.raw<FocusCandidate | null>(null)
  let currentToken = ''
  let writes = Promise.resolve()

  $effect(() => {
    const scope = owner
    selection = null
    if (scope !== undefined)
      return untrack(() => displayOptions.connect(displayKey(scope)))
  })

  $effect(() => {
    const until = options.pausedUntil
    displayOptions.paused = until > Date.now()
    if (until > Date.now()) {
      const timer = setTimeout(() => {
        displayOptions.paused = false
      }, Math.min(until - Date.now(), TODO_FOCUS.PAUSE_MS))
      return () => {
        clearTimeout(timer)
      }
    }
  })

  const candidates = $derived(owner === undefined || !displayOptions.ready || !configStore.config.desktopNotesEnabled
    ? []
    : focusCandidates(desktopNotesStore.notes, owner, options, today))
  const index = $derived.by(() => {
    const selected = selection
    if (!selected)
      return 0
    return Math.max(0, candidates.findIndex(item => item.noteId === selected.noteId
      && item.updatedAt === selected.updatedAt && item.index === selected.index && item.text === selected.text))
  })
  const current = $derived(candidates[index])

  function serialize(item: FocusCandidate, token: string): FocusView {
    const days = item.days
    let due = ''
    if (days === 0)
      due = t('desktopNotes.todo.due.today')
    else if (days === 1)
      due = t('desktopNotes.focus.tomorrow')
    else if (days !== undefined)
      due = i18n.format(days < 0 ? 'desktopNotes.todo.due.overdue' : 'desktopNotes.todo.due.remaining', { days: Math.abs(days) })
    return {
      token,
      text: item.text.slice(0, 512),
      detail: [due, item.high ? t('desktopNotes.focus.high') : ''].filter(Boolean).join(' · '),
      tone: days === undefined || days > options.days ? 'high' : days < 0 ? 'overdue' : 'soon',
      counter: candidates.length > 1 ? `${index + 1}/${candidates.length}` : '',
      background: options.background,
      transparency: options.transparency,
      theme: configStore.config.theme,
      open: t('desktopNotes.focus.open'),
      next: t('desktopNotes.focus.next'),
      pause: t('desktopNotes.focus.pause'),
    }
  }

  // 收起动作与展示串行化。过时的展示可跳过，清屏不可跳过。
  function publish(view: FocusView | null) {
    const payload = view && { view, position: options.position, monitor: options.monitor, offset: options.offset }
    currentToken = view?.token ?? ''
    writes = writes.then(async () => {
      if (view && currentToken !== view.token)
        return
      await invoke('set_todo_focus', { payload })
      displayOptions.unavailable = false
    }).catch((error) => {
      displayOptions.unavailable = true
      logger.error('Could not update the Todo reminder window', error)
    })
  }

  $effect(() => {
    displayOptions.count = candidates.length
    if (!current || displayOptions.paused) {
      displayOptions.actualPosition = ''
      publish(null)
    }
    else {
      publish(serialize(current, crypto.randomUUID()))
    }
  })

  async function locate(item: FocusCandidate) {
    const scope = owner
    await desktopNotesStore.init(true)
    if (scope !== owner || !candidates.some(task => task.noteId === item.noteId))
      return
    await desktopNotesStore.openNoteWindow(item.noteId, true)
    if (scope === owner)
      await emitTo(DESKTOP_NOTES.WINDOW_LABEL_PREFIX + item.noteId, TODO_FOCUS.LOCATE, item)
  }

  onMount(() => {
    const day = watchTodoDay(value => today = value)
    const action = listen<{ token: string, action: string }>(TODO_FOCUS.ACTION, ({ payload }) => {
      if (!current || !currentToken || currentToken !== payload.token || displayOptions.paused)
        return
      if (payload.action === 'next')
        selection = candidates[(index + 1) % candidates.length]
      if (payload.action === 'pause')
        displayOptions.update({ pausedUntil: Date.now() + TODO_FOCUS.PAUSE_MS })
      if (payload.action === 'open') {
        void locate(current).catch((error) => {
          logger.warn('Could not open the task from the reminder', error)
          appState.setError(t('desktopNotes.openError'))
        })
      }
    })
    const position = listen<string>(TODO_FOCUS.POSITION, ({ payload }) => {
      displayOptions.actualPosition = payload
    })
    return () => {
      day()
      for (const pending of [action, position])
        void pending.then(stop => stop()).catch(error => logger.warn('Failed to release reminder listener', error))
    }
  })
  onDestroy(() => publish(null))
</script>
