<script lang='ts'>
  import type { Locale } from '$lib/i18n'
  import type { DesktopNoteBounds, DesktopNoteColor } from '$lib/types/desktop-note'
  import type { FocusCandidate } from '$lib/utils/todo-focus'
  import type { UnlistenFn } from '@tauri-apps/api/event'
  import type { ThemeMode } from 'ai-ask-shared/appearance'
  import type { DesktopNoteTodoPreferences } from 'ai-ask-shared/todo'
  import DesktopNoteTodoEditor from '$lib/components/DesktopNoteTodoEditor.svelte'
  import MarkdownContent from '$lib/components/MarkdownContent.svelte'
  import { DEFAULT_LOCALE, i18n } from '$lib/i18n'
  import { desktopRouter } from '$lib/navigation/router.svelte'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { desktopNotesStore } from '$lib/stores/desktop-notes.svelte'
  import { createPaperOverride, displayKey, displayOptions } from '$lib/stores/note-display.svelte'
  import { DEFAULT_DESKTOP_NOTE_TODO_PREFERENCES, DESKTOP_NOTE_COLOR_PRESETS, DESKTOP_NOTES, KNOWLEDGE, TODO_FOCUS } from '$lib/utils/constants'
  import { registerExitFlush } from '$lib/utils/exit-flush'
  import { logger } from '$lib/utils/logger'
  import { loadNoteTodoPreferences, saveNoteTodoPreferences, watchDesktopNotes } from '$lib/utils/storage'
  import { BookOpen, X } from '@lucide/svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { emit, emitTo, listen } from '@tauri-apps/api/event'
  import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
  import { onMount, untrack } from 'svelte'

  const t = i18n.t
  const appWindow = getCurrentWebviewWindow()
  const noteId = new URLSearchParams(desktopRouter.search).get('noteId') ?? ''
  const closePromptId = $props.id()

  let isExiting = $state(false)
  let saveError = $state(false)
  let signInRequired = $state(false)
  let initializationError = $state(false)
  let retryInitialization: () => void = () => {}
  let todoEditor = $state<DesktopNoteTodoEditor>()
  let mode = $state<'edit' | 'preview'>('preview')
  let colorPanelOpen = $state(false)
  let locale = $state<Locale | null>(null)
  let todoPreferences = $state<DesktopNoteTodoPreferences>(DEFAULT_DESKTOP_NOTE_TODO_PREFERENCES)
  let todoPreferencesReady = $state(false)
  let closeDialog = $state<HTMLDialogElement>()
  let closing = $state(false)
  let geometryTimer: ReturnType<typeof setTimeout> | undefined
  let pendingGeometry = Promise.resolve()
  let pendingTodoPreferences = Promise.resolve()

  const currentNote = $derived(noteId ? desktopNotesStore.getNoteById(noteId) : null)
  const isTodo = $derived(currentNote?.kind === 'todo')
  const cloudEnabled = $derived(configStore.config.desktopNotesSyncEnabled && (isTodo || configStore.config.knowledgeSyncEnabled))
  const paper = createPaperOverride()
  const account = $derived(currentNote ? currentNote.sync.ownerId ?? null : undefined)
  let preview = $state<number | null>(null)
  const transparency = $derived(preview ?? paper.value ?? displayOptions.value.paper)

  $effect(() => {
    const scope = account
    if (scope === undefined)
      return
    preview = null
    const stop = untrack(() => displayOptions.connect(displayKey(scope), true))
    const stopPaper = untrack(() => paper.connect(displayKey(scope, noteId)))
    return () => {
      stop()
      stopPaper()
    }
  })

  function commitPaper() {
    if (preview !== null) {
      paper.save(preview)
      preview = null
    }
  }

  function commitCurrentGeometry() {
    pendingGeometry = pendingGeometry.catch(() => {}).then(async () => {
      if (!noteId) {
        return
      }
      const bounds = await invoke<DesktopNoteBounds | null>('capture_desktop_note_bounds')
      if (bounds) {
        await desktopNotesStore.updateNoteBounds(noteId, bounds)
      }
    })
    return pendingGeometry
  }

  function scheduleGeometrySync() {
    clearTimeout(geometryTimer)
    geometryTimer = setTimeout(() => {
      geometryTimer = undefined
      void commitCurrentGeometry().catch(error => logger.warn('Failed to commit sticky note geometry', error))
    }, DESKTOP_NOTES.GEOMETRY_DEBOUNCE_MS)
  }

  function handleContentChange(content: string) {
    void desktopNotesStore.updateNoteContent(noteId, content)
  }

  function handleTodoPreferencesChange(preferences: DesktopNoteTodoPreferences) {
    todoPreferences = preferences
    pendingTodoPreferences = pendingTodoPreferences.catch(() => {}).then(() => saveNoteTodoPreferences(noteId, preferences))
    void pendingTodoPreferences.catch(error => logger.warn('Failed to save note task preferences', { noteId, error }))
  }

  async function flushTodoPreferences() {
    commitPaper()
    await paper.flush()
    await pendingTodoPreferences.catch(() => {})
    if (todoPreferencesReady && currentNote?.kind === 'todo')
      await saveNoteTodoPreferences(noteId, todoPreferences)
  }

  function handleContentInput(event: Event) {
    handleContentChange((event.target as HTMLTextAreaElement).value)
  }

  async function openDocument() {
    try {
      await desktopNotesStore.flushPersistPublic()
      await emitTo('main', KNOWLEDGE.OPEN, noteId)
      await invoke('show_main_window_for_selection')
    }
    catch {
      saveError = true
    }
  }

  async function retrySave() {
    try {
      await desktopNotesStore.flushPersistPublic()
      saveError = false
    }
    catch {
      saveError = true
    }
  }

  function finishTodoEditing() {
    if (!isExiting && !closing && !closeDialog?.open) {
      todoEditor?.finishEditing()
    }
  }

  function handleWindowBlur() {
    mode = 'preview'
    // 切到其他窗口后，WebView 仍可能把原输入框保留为 activeElement。
    finishTodoEditing()
  }

  function handleNoteMouseLeave() {
    // 鼠标跨出窗口不等于键盘输入结束，尤其是中文候选窗和多屏输入。
    if (document.activeElement?.matches('.todo-editor textarea, .todo-editor input.todo-text'))
      return
    finishTodoEditing()
  }

  async function handleColorChange(color: DesktopNoteColor) {
    await desktopNotesStore.updateNoteColor(noteId, color)
    colorPanelOpen = false
  }

  function promptCloseWindow() {
    if (!isExiting && !closing) {
      closeDialog?.showModal()
    }
  }

  async function handleCloseWindow() {
    if (isExiting || closing) {
      return
    }
    closeDialog?.close()
    try {
      await appWindow.close()
    }
    catch (error) {
      logger.error('Failed to close sticky note', error)
    }
  }

  function handleGlobalDoubleClick(event: MouseEvent) {
    const target = event.target as HTMLElement | null
    if (!isTodo && target?.closest('.content-area')) {
      mode = 'edit'
    }
  }

  onMount(() => {
    const unlisteners: UnlistenFn[] = []
    let disposed = false
    window.addEventListener('dblclick', handleGlobalDoubleClick)

    function register(registration: Promise<UnlistenFn>) {
      void registration.then((cleanup) => {
        if (disposed) {
          cleanup()
        }
        else {
          unlisteners.push(cleanup)
        }
      }).catch(error => logger.warn('Failed to register sticky note event listener', error))
    }

    let ready: Promise<void> | undefined
    function initializeReady(): Promise<void> {
      if (ready) {
        return ready
      }
      const loadAppearance = configStore.init().then(async () => {
        const requestedLocale = configStore.config.locale ?? DEFAULT_LOCALE
        await i18n.locale.set(requestedLocale)
        if (!disposed) {
          document.documentElement.lang = requestedLocale
          locale = requestedLocale
        }
      })
      const loadNote = desktopNotesStore.init().then(async () => {
        if (!currentNote && noteId) {
          logger.warn('Sticky note not found in local storage', { noteId })
        }
        if (!todoPreferencesReady && currentNote?.kind === 'todo') {
          todoPreferences = await loadNoteTodoPreferences(noteId)
        }
        todoPreferencesReady = true
      })
      ready = Promise.all([loadAppearance, loadNote]).then(() => {
        initializationError = false
      }).catch((error) => {
        ready = undefined
        initializationError = true
        throw error
      })
      return ready
    }
    retryInitialization = () => {
      void initializeReady().catch(error => logger.error('Failed to initialize sticky note', error))
    }
    retryInitialization()

    register(appWindow.onCloseRequested(async (event) => {
      event.preventDefault()
      if (closing || isExiting) {
        return
      }
      closing = true
      closeDialog?.close()
      try {
        await initializeReady()
        todoEditor?.flushDrafts()
        if (geometryTimer) {
          clearTimeout(geometryTimer)
          geometryTimer = undefined
        }
        await commitCurrentGeometry()
        if (!isTodo)
          await desktopNotesStore.flushPersistPublic()
        await desktopNotesStore.markNoteHiddenLocally(noteId)
        await Promise.all([desktopNotesStore.flushPersistPublic(), flushTodoPreferences()])
      }
      catch (error) {
        logger.warn('Failed to save sticky note before closing', error)
        saveError = true
        closing = false
        return
      }
      try {
        await appWindow.destroy()
      }
      catch (error) {
        logger.error('Failed to destroy sticky note', error)
      }
      finally {
        closing = false
      }
    }))

    register(listen<{ theme?: ThemeMode }>('theme-changed', ({ payload }) => {
      if (payload.theme) {
        configStore.config.theme = payload.theme
        configStore.applyTheme()
      }
    }))
    register(registerExitFlush({
      flush: async () => {
        await initializeReady()
        todoEditor?.flushDrafts()
        clearTimeout(geometryTimer)
        geometryTimer = undefined
        await commitCurrentGeometry()
        await Promise.all([desktopNotesStore.flushPersistPublic(), flushTodoPreferences()])
      },
      setExiting: (value) => {
        isExiting = value
        if (value) {
          closeDialog?.close()
        }
      },
      onFailure: () => {
        saveError = true
        appState.setError(t('desktopNotes.saveFailed'))
      },
    }))
    register(watchDesktopNotes(() => {
      if (!disposed && !isExiting)
        void desktopNotesStore.init(true).catch(error => logger.warn('Failed to refresh sticky note', error))
    }))
    register(appWindow.listen(DESKTOP_NOTES.GEOMETRY_CAPTURE_EVENT, scheduleGeometrySync))
    register(appWindow.listen<FocusCandidate>(TODO_FOCUS.LOCATE, ({ payload }) => {
      if (!isExiting && !closing && payload.noteId === noteId && payload.updatedAt === currentNote?.updatedAt)
        todoEditor?.locate(payload.index, payload.text)
    }))
    register(listen<{ paused: boolean, enabled: boolean, markdown: boolean }>(DESKTOP_NOTES.SIGN_IN_REQUIRED_EVENT, ({ payload }) => {
      signInRequired = payload.paused
      configStore.config.desktopNotesSyncEnabled = payload.enabled
      configStore.config.knowledgeSyncEnabled = payload.markdown
    }).then((unlisten) => {
      void emit(DESKTOP_NOTES.SESSION_QUERY_EVENT).catch(error => logger.warn('Failed to request sync status', error))
      return unlisten
    }))
    register(appWindow.listen('tauri://blur', handleWindowBlur))

    return () => {
      disposed = true
      window.removeEventListener('dblclick', handleGlobalDoubleClick)
      unlisteners.forEach(cleanup => cleanup())
      clearTimeout(geometryTimer)
    }
  })
</script>

<svelte:head>
  <title>{locale ? t('desktopNotes.windowTitle') : ''}</title>
</svelte:head>

{#if initializationError}
  <div class='empty-shell'>
    <p role='alert'>{t('errors.loadFailed')}</p>
    <button type='button' onclick={() => retryInitialization()}>{t('common.retry')}</button>
  </div>
{:else if currentNote && locale}
  <div
    class='note-shell'
    role='group'
    aria-label={t('desktopNotes.windowTitle')}
    data-color={currentNote.color}
    style:--paper-strength={`${100 - transparency}%`}
    class:thin={transparency > 35}
    inert={isExiting || closing}
    onmouseleave={handleNoteMouseLeave}
  >
    <header class='note-header'>
      <div class='header-tools'>
        <button
          class='color-dot-btn'
          aria-expanded={colorPanelOpen}
          aria-label={t('desktopNotes.changeColor')}
          type='button'
          title={t('desktopNotes.changeColor')}
          onclick={() => { colorPanelOpen = !colorPanelOpen }}
        >
          <span class='color-dot current'></span>
        </button>
      </div>

      <!-- 中间拖拽区（唯一拖拽热区，不挡交互元素） -->
      <div class='drag-region' data-tauri-drag-region>
        <span>{currentNote.title || t(currentNote.kind === 'todo' ? 'desktopNotes.todo.label' : 'desktopNotes.markdownLabel')}</span>
      </div>

      {#if !isTodo}
        <button type='button' class='close-btn' aria-label={t('knowledge.title')} title={t('knowledge.title')} onclick={openDocument}>
          <BookOpen size={15} />
        </button>
      {/if}
      <button
        class='close-btn'
        type='button'
        onclick={promptCloseWindow}
        title={t('common.close')}
        aria-label={t('common.close')}
      >
        <X size={16} />
      </button>
    </header>

    <dialog class='close-dialog' bind:this={closeDialog} aria-labelledby={closePromptId}>
      <p id={closePromptId}>{t('desktopNotes.confirmClose')}</p>
      <form method='dialog'>
        <button type='submit'>{t('common.cancel')}</button>
        <button type='button' onclick={handleCloseWindow}>{t('common.close')}</button>
      </form>
    </dialog>

    {#if colorPanelOpen}
      <div class='color-panel'>
        {#each DESKTOP_NOTE_COLOR_PRESETS as preset (preset.id)}
          <button
            class='color-dot-option'
            class:active={preset.id === currentNote.color}
            type='button'
            aria-label={t(`desktopNotes.colors.${preset.id}`)}
            title={t(`desktopNotes.colors.${preset.id}`)}
            style={`--dot-bg:${preset.background}; --dot-border:${preset.accent};`}
            onclick={() => handleColorChange(preset.id)}
          ></button>
        {/each}
        <label class='paper-slider'>
          {t('desktopNotes.focus.transparency')}
          <input type='range' min='0' max={TODO_FOCUS.MAX_PAPER} step='5' disabled={!paper.ready}
            value={transparency} oninput={e => preview = e.currentTarget.valueAsNumber} onchange={commitPaper} />
          <output>{transparency}%</output>
        </label>
        <button class='inherit' type='button' disabled={paper.value === null || !paper.ready}
          onclick={() => {
            preview = null
            paper.save(null)
          }}>{t('desktopNotes.focus.inherit')}</button>
      </div>
    {/if}

    {#if paper.failed || displayOptions.failed}
      <p role='alert'>{t('desktopNotes.focus.failed')}</p>
    {/if}
    {#if saveError || desktopNotesStore.persistFailed}
      <p role='alert'>
        {t(desktopNotesStore.persistFailed ? 'quickNotes.saveFailed' : 'desktopNotes.saveFailed')}
        {#if desktopNotesStore.persistFailed}
          <button type='button' onclick={retrySave}>{t('common.retry')}</button>
        {/if}
      </p>
    {:else if desktopNotesStore.conflictNoteId === noteId}
      <p role='status'>{t('quickNotes.conflict')}</p>
    {/if}
    <div class='content-area'>
      {#if isTodo}
        {#if todoPreferencesReady}
          <DesktopNoteTodoEditor
            bind:this={todoEditor}
            content={currentNote.content}
            preferences={todoPreferences}
            onChange={handleContentChange}
            onPreferencesChange={handleTodoPreferencesChange}
          />
        {/if}
      {:else if mode === 'edit'}
        <textarea
          class='note-editor'
          value={currentNote.content}
          placeholder={t('desktopNotes.contentPlaceholder')}
          oninput={handleContentInput}
          onblur={() => { mode = 'preview' }}
        ></textarea>
      {:else}
        <div class='note-preview markdown-body'>
          <MarkdownContent content={currentNote.content} scope={noteId}>
            <p class='empty-hint'>{t('desktopNotes.previewEmpty')}</p>
          </MarkdownContent>
        </div>
      {/if}
    </div>

    {#if cloudEnabled && signInRequired && currentNote.sync.ownerId}
      <div class='sync-indicator' role='status' data-status='paused'>{t('desktopNotes.sync.signInRequired')}</div>
    {:else if cloudEnabled && currentNote.sync.ownerId && (currentNote.sync.dirty || currentNote.sync.lastSyncedAt !== null)}
      <div class='sync-indicator' role='status' data-status={currentNote.sync.dirty ? 'pending' : 'success'}>
        {t(currentNote.sync.dirty ? 'desktopNotes.sync.pending' : 'desktopNotes.sync.autoSyncSuccess')}
      </div>
    {/if}
  </div>
{:else if !desktopNotesStore.initialized || !locale}
  <div class='empty-shell loading'>
    <p>{t('desktopNotes.loading')}</p>
  </div>
{:else}
  <div class='empty-shell'>
    <p>{t('desktopNotes.notFoundDescription')}</p>
  </div>
{/if}

<style>
    :global(html), :global(body) {
        margin: 0;
        overflow: hidden;
        background: transparent;
    }

    .note-shell {
        --paper-color: #FFF4B5;
        --paper-accent: #E5B300;
        --note-text: #3A2A00;
        --note-bg: var(--paper-color);
        --note-accent: var(--paper-accent);
        width: 100vw;
        height: 100vh;
        display: flex;
        flex-direction: column;
        background: color-mix(in srgb, var(--note-bg) var(--paper-strength), transparent);
        color: var(--note-text);
        box-sizing: border-box;
        overflow: hidden;
    }

    .note-shell[data-color='mint'] {
        --paper-color: #DDF8E8;
        --paper-accent: #23A56B;
        --note-text: #123A27;
    }

    .note-shell[data-color='sky'] {
        --paper-color: #DDEEFF;
        --paper-accent: #2B78E4;
        --note-text: #102A43;
    }

    .note-shell[data-color='lavender'] {
        --paper-color: #EEE6FF;
        --paper-accent: #7C4DFF;
        --note-text: #28185A;
    }

    .note-shell[data-color='rose'] {
        --paper-color: #FFE2EA;
        --paper-accent: #E64980;
        --note-text: #5B1830;
    }

    .note-shell[data-color='slate'] {
        --paper-color: #E6ECF5;
        --paper-accent: #52667A;
        --note-text: #1E2933;
    }

    :global(:root.dark) .note-shell {
        --note-bg: color-mix(in srgb, var(--paper-accent) 16%, var(--color-base-100));
        --note-accent: color-mix(in srgb, var(--paper-accent) 52%, var(--paper-color));
        --note-text: var(--paper-color);
    }

    .note-header { display: flex; align-items: center; gap: 6px; padding: 3px 8px; min-height: 34px; border-bottom: 1px solid color-mix(in srgb, var(--note-text) 9%, transparent); }

    .drag-region { flex: 1; min-width: 0; min-height: 24px; display: flex; align-items: center; cursor: move; overflow: hidden; user-select: none; }

    .header-tools {
        display: flex;
        gap: 0.35rem;
        align-items: center;
    }

    /* 关闭按钮：始终可点击，默认半透明；hover/focus 加强 */
    .close-btn { width: 26px; height: 26px; border-radius: 7px; background: transparent; border: 0; color: color-mix(in srgb, var(--note-text) 70%, transparent); display: grid; place-items: center; cursor: pointer; }

    .close-btn:hover { color: var(--note-text); background: color-mix(in srgb, var(--note-text) 9%, transparent); }

    .close-btn:focus-visible {
        opacity: 1;
        outline: 2px solid color-mix(in srgb, #ef4444 60%, transparent);
        outline-offset: 1px;
    }

    .close-dialog { box-sizing: border-box;
        width: min(18rem, calc(100% - 1.25rem));
        padding: 0.85rem;
        border: 1px solid var(--note-accent);
        border-radius: var(--radius-box);
        background: var(--note-bg);
        color: var(--note-text); }

    .close-dialog::backdrop {
        background: rgb(0 0 0 / 28%);
    }

    .close-dialog p {
        margin: 0 0 0.65rem;
    }

    .close-dialog form {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 0.4rem;
    }

    .close-dialog button {
        padding: 0.3rem 0.6rem;
        border: 1px solid var(--note-accent);
        border-radius: 0.25rem;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
    }

    .close-dialog button:hover {
        background: color-mix(in srgb, var(--note-accent) 20%, transparent);
    }

    .color-dot-btn {
        border: none;
        background: none;
        padding: 0.15rem;
        cursor: pointer;
    }

    .color-dot.current {
        display: block;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: var(--note-accent);
        border: 2px solid color-mix(in srgb, var(--note-accent) 60%, var(--color-base-100));
        transition: transform 0.15s ease;
    }

    .color-dot-btn:hover .color-dot.current {
        transform: scale(1.15);
    }

    .color-panel {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.4rem;
        padding: 0.35rem 0.5rem;
        background: color-mix(in srgb, var(--color-base-100) 55%, var(--note-bg));
        border-bottom: 1px solid color-mix(in srgb, var(--note-accent) 15%, transparent);
    }

    .paper-slider {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        font-size: 12px;
    }
    .paper-slider input { flex: 1; min-width: 36px; accent-color: var(--note-text); }
    .inherit {
        order: -1;
        border: none;
        background: none;
        color: inherit;
        font-size: 11px;
        cursor: pointer;
    }
    .inherit:disabled { opacity: .6; }
    .note-shell.thin { text-shadow: 0 0 3px var(--note-bg), 1px 1px 2px var(--note-bg); }
    .note-shell:has(.note-editor:focus, :global(.todo-editor input.todo-text:focus), :global(.todo-editor textarea:focus)) {
        background: var(--note-bg);
    }

    .color-dot-option {
        width: 18px;
        height: 18px;
        border-radius: 50%;
        border: 2px solid var(--dot-border);
        background: var(--dot-bg);
        cursor: pointer;
        padding: 0;
        transition: transform 0.15s ease, box-shadow 0.15s ease;
    }

    .color-dot-option:hover {
        transform: scale(1.2);
    }

    .color-dot-option.active {
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dot-border) 40%, var(--color-base-100));
        transform: scale(1.15);
    }

    .content-area {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
    }

    .note-editor { flex: 1;
        min-height: 0;
        resize: none;
        border: none;
        outline: none;
        background: transparent;
        color: var(--note-text);
        font: inherit;
        font-size: 15px;
        line-height: 1.65;
        padding: 12px 15px;
        box-sizing: border-box;
        overflow: auto; }

    .note-editor::placeholder {
        color: color-mix(in srgb, var(--note-text) 45%, transparent);
    }

    .note-preview { flex: 1;
        min-height: 0;
        padding: 12px 15px;
        box-sizing: border-box;
        overflow: auto;
        color: color-mix(in srgb, var(--note-text) 90%, black);
        font-size: 15px;
        line-height: 1.65;
        word-break: break-word; }

    .note-preview :global(*) {
        box-sizing: border-box;
    }

    .note-preview :global(h1),
    .note-preview :global(h2),
    .note-preview :global(h3) {
        margin-top: 0;
    }

    .note-preview :global(p) {
        margin: 0.3rem 0;
    }

    .note-preview :global(ul),
    .note-preview :global(ol) {
        margin: 0.3rem 0;
        padding-left: 1.4rem;
    }

    .note-preview :global(li + li) {
        margin-top: 0.15rem;
    }

    .note-preview :global(blockquote) {
        margin: 0.45rem 0;
        padding: 0.25rem 0.55rem;
        border-left: 3px solid color-mix(in srgb, var(--note-accent) 65%, var(--color-base-100) 20%);
        background: color-mix(in srgb, var(--note-accent) 8%, var(--color-base-100) 82%);
        border-radius: 0.2rem;
        color: color-mix(in srgb, var(--note-text) 90%, black);
    }

    .note-preview :global(blockquote p) {
        margin: 0.2rem 0;
    }

    .note-preview :global(a) {
        color: color-mix(in srgb, var(--note-accent) 80%, #1d4ed8 20%);
        text-decoration: underline;
        text-underline-offset: 0.12rem;
        word-break: break-all;
    }

    .note-preview :global(a:hover) {
        opacity: 0.9;
    }

    .note-preview :global(hr) {
        border: none;
        border-top: 1px solid color-mix(in srgb, var(--note-accent) 25%, transparent);
        margin: 0.6rem 0;
    }

    .note-preview :global(table) {
        width: 100%;
        margin: 0.5rem 0;
        border-collapse: collapse;
        border: 1px solid color-mix(in srgb, var(--note-accent) 35%, var(--color-base-100) 40%);
        font-size: 0.84rem;
        background: color-mix(in srgb, var(--color-base-100) 65%, var(--note-bg));
    }

    .note-preview :global(th),
    .note-preview :global(td) {
        border: 1px solid color-mix(in srgb, var(--note-accent) 28%, var(--color-base-100) 45%);
        padding: 0.35rem 0.45rem;
        text-align: left;
        vertical-align: top;
    }

    .note-preview :global(thead th) {
        background: color-mix(in srgb, var(--note-accent) 14%, var(--color-base-100) 75%);
        font-weight: 600;
    }

    .note-preview :global(tbody tr:nth-child(even)) {
        background: color-mix(in srgb, var(--note-accent) 6%, var(--color-base-100) 82%);
    }

    .note-preview :global(pre) {
        padding: 0.55rem;
        border-radius: 0.4rem;
        background: color-mix(in srgb, var(--note-accent) 8%, var(--color-base-100) 70%);
        overflow: auto;
        font-size: 0.82rem;
        border: 1px solid color-mix(in srgb, var(--note-accent) 22%, var(--color-base-100) 50%);
    }

    .note-preview :global(code) {
        font-family: Consolas, 'Courier New', monospace;
    }

    .note-preview :global(:not(pre) > code) {
        padding: 0.08rem 0.25rem;
        border-radius: 0.24rem;
        background: color-mix(in srgb, var(--note-accent) 10%, var(--color-base-100) 74%);
        border: 1px solid color-mix(in srgb, var(--note-accent) 22%, var(--color-base-100) 55%);
        font-size: 0.82rem;
    }

    .note-preview :global(input[type='checkbox']) {
        margin-right: 0.28rem;
        accent-color: color-mix(in srgb, var(--note-accent) 85%, #1d4ed8 15%);
        transform: translateY(1px);
    }

    .note-preview :global(.empty-hint) {
        color: color-mix(in srgb, var(--note-text) 45%, transparent);
        font-style: italic;
    }

    .sync-indicator {
        padding: 0.15rem 0.5rem;
        font-size: 0.7rem;
        text-align: center;
        opacity: 0.6;
        color: var(--note-text);
        border-top: 1px solid color-mix(in srgb, var(--note-accent) 12%, transparent);
        transition: opacity 0.3s ease;
    }

    .sync-indicator[data-status='success'] {
        color: var(--success-color);
    }

    .empty-shell {
        width: 100vw;
        height: 100vh;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
        background: var(--bg-primary, #fafafa);
        color: var(--text-secondary, #666);
        font-size: 0.875rem;
    }
    .drag-region span { pointer-events: none; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; font: 600 12px var(--ui-font); opacity: .8; }
    .note-shell .close-dialog button:last-child { background: var(--note-text); color: var(--note-bg); }
    .note-editor:focus-visible { outline: 1px solid color-mix(in srgb, var(--note-accent) 40%, transparent); outline-offset: -2px; }
    .close-btn :global(svg) { pointer-events: none; }
</style>
