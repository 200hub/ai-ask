<script lang='ts'>
  import type { DesktopNote, QuickNotePlacement, QuickNotesScope } from '$lib/types/desktop-note'
  import type { UnlistenFn } from '@tauri-apps/api/event'
  import type { QuickTabs } from 'ai-ask-shared/quick-note-tabs'
  import { DEFAULT_LOCALE, i18n } from '$lib/i18n'
  import { desktopNotesStore as store } from '$lib/stores/desktop-notes.svelte'
  import { DESKTOP_NOTES, QUICK_NOTES } from '$lib/utils/constants'
  import { registerExitFlush } from '$lib/utils/exit-flush'
  import { logger } from '$lib/utils/logger'
  import { getConfig, initStore, watchDesktopNotes, withConfigWrite } from '$lib/utils/storage'
  import { Tooltip } from '@h-ai/ui/components/compounds/index'
  import { Pin, PinOff, X } from '@lucide/svelte'
  import { emit, emitTo, listen } from '@tauri-apps/api/event'
  import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
  import QuickNotes from 'ai-ask-shared/quick-notes'
  import { onMount } from 'svelte'

  const t = i18n.t
  const win = getCurrentWebviewWindow()
  const systemTheme = matchMedia('(prefers-color-scheme: dark)')
  let theme: QuickNotesScope['theme'] = 'system'
  let editor: { flush: () => Promise<void>, focusEditor: () => Promise<void> } | undefined = $state()
  let owner = $state<string | null>(null)
  let ready = $state(false)
  let pinned = $state(false)
  let enabled = $state(false)
  let syncing = $state(false)
  let exiting = $state(false)
  let hiding = $state(false)
  let failure = $state(false)
  let switching = $state(false)
  let nextOwner: string | null = null
  let transitions = Promise.resolve()
  const tabsKey = $derived(QUICK_NOTES.TABS_KEY + JSON.stringify(owner))
  const notes = $derived(store.activeNotes.filter(note =>
    note.kind !== 'todo' && (!note.sync.ownerId || note.sync.ownerId === owner),
  ).sort((a, b) => b.updatedAt - a.updatedAt))

  function writePreference(key: string, value: unknown) {
    return withConfigWrite(async () => {
      const storage = await initStore()
      await storage.set(key, value)
      await storage.save()
    })
  }

  async function save(previous: DesktopNote | undefined, title: string, content: string) {
    const scope = owner
    const note = previous && store.getNoteById(previous.id)
    if (note?.sync.ownerId && note.sync.ownerId !== scope)
      throw new Error('Quick note owner changed')
    if (note && note.deletedAt === null && note.kind !== 'todo' && note.content === content) {
      // 保存失败后内存中可能已有本次正文，重试原队列即可。
      await store.flushPersistPublic()
      return note
    }
    if (!note || note.deletedAt !== null || note.kind === 'todo' || note.content !== previous?.content) {
      // 另一个编辑窗口已改写或删除了原文，保留当前草稿为独立便签。
      return store.createNote('markdown', { title, content, visible: false, ownerId: scope ?? undefined })
    }
    await store.updateNote(note.id, { content, ...(note.title === previous.title && { title }) })
    await store.flushPersistPublic()
    return store.getNoteById(note.id)!
  }

  async function pin(note: DesktopNote) {
    const current = notes.find(item => item.id === note.id)
    if (!current)
      return
    const request = crypto.randomUUID()
    const payload: QuickNotePlacement = { request, owner, id: current.id, visible: !(enabled && current.visible) }
    let finish!: (success: boolean) => void
    const response = new Promise<boolean>((resolve) => {
      finish = resolve
    })
    const stop = await listen<boolean>(QUICK_NOTES.PLACED + request, event => finish(event.payload))
    const timer = setTimeout(finish, QUICK_NOTES.PLACEMENT_TIMEOUT_MS, false)
    try {
      await emitTo('main', QUICK_NOTES.PLACE, payload)
      if (!await response)
        throw new Error('Quick note placement failed')
      await store.init(true)
    }
    finally {
      clearTimeout(timer)
      stop()
    }
  }

  async function rememberWindow() {
    if (await win.isMaximized() || await win.isMinimized())
      return
    const size = (await win.innerSize()).toLogical(await win.scaleFactor())
    if (size.width && size.height)
      await writePreference(QUICK_NOTES.WINDOW_KEY, { width: size.width, height: size.height, pinned })
  }

  async function togglePin() {
    try {
      await win.setAlwaysOnTop(!pinned)
      pinned = !pinned
      await rememberWindow()
    }
    catch {
      failure = true
    }
  }

  async function flush() {
    await editor?.flush()
    await store.flushPersistPublic()
    await rememberWindow()
    failure = false
  }

  async function hide() {
    if (hiding || exiting)
      return
    hiding = true
    try {
      await flush()
      await win.hide()
    }
    catch {
      failure = true
    }
    finally {
      hiding = false
    }
  }

  function setOwner(next: string | null) {
    nextOwner = next
    if (owner === nextOwner && !switching)
      return
    switching = true
    transitions = transitions.then(async () => {
      await editor?.flush()
      await store.init(true)
      owner = nextOwner
      switching = false
      failure = false
    }).catch(() => { failure = true })
  }

  function retry() {
    if (switching) {
      setOwner(nextOwner)
    }
    else {
      void (ready ? flush() : initialize()).catch(() => {
        failure = true
      })
    }
  }

  function applyTheme() {
    document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && systemTheme.matches))
  }

  async function applyAppearance(config: Pick<QuickNotesScope, 'theme' | 'locale'>) {
    theme = config.theme
    applyTheme()
    const locale = config.locale ?? DEFAULT_LOCALE
    if (ready && document.documentElement.lang === locale)
      return
    await i18n.locale.set(locale)
    document.documentElement.lang = i18n.locale.get()
    await win.setTitle(t('quickNotes.title'))
  }

  async function initialize() {
    const [config, storage] = await Promise.all([getConfig(), initStore(), store.init(true)])
    await applyAppearance(config)
    pinned = (await storage.get<{ pinned?: boolean }>(QUICK_NOTES.WINDOW_KEY))?.pinned === true
    ready = true
    failure = false
  }

  onMount(() => {
    let disposed = false
    const stops: UnlistenFn[] = []
    systemTheme.addEventListener('change', applyTheme)
    function register(handle: Promise<UnlistenFn>) {
      void handle.then((stop) => {
        if (disposed)
          stop()
        else
          stops.push(stop)
      }).catch((error) => {
        logger.warn('Failed to register quick notes listener', error)
        failure = true
      })
    }
    register(registerExitFlush({
      flush,
      setExiting: (value) => { exiting = value },
      onFailure: () => { failure = true },
    }))
    register(win.onCloseRequested((event) => {
      event.preventDefault()
      void hide()
    }))
    register(listen(QUICK_NOTES.HIDE, () => void hide()))
    register(listen(QUICK_NOTES.FOCUS, () => void editor?.focusEditor()))
    register(listen<QuickNotesScope>(QUICK_NOTES.OWNER, ({ payload }) => {
      if (exiting)
        return
      syncing = payload.syncing
      enabled = payload.enabled
      void applyAppearance(payload).catch(error => logger.warn('Failed to refresh quick notes appearance', error))
      setOwner(payload.owner ?? null)
    }).then((stop) => {
      void emit(DESKTOP_NOTES.SESSION_QUERY_EVENT)
      return stop
    }))
    register(watchDesktopNotes(() => {
      if (!disposed && !exiting) {
        void store.init(true).catch(() => {
          failure = true
        })
      }
    }, { includeBounds: false }))
    void initialize().catch(() => {
      failure = true
    })
    return () => {
      disposed = true
      systemTheme.removeEventListener('change', applyTheme)
      stops.forEach(stop => stop())
    }
  })
</script>

<div class='quick-window' inert={exiting || hiding}>
  {#if failure}
    <div role='alert'>
      {t(ready ? 'desktopNotes.saveFailed' : 'errors.loadFailed')}
      <button type='button' onclick={retry}>{t('common.retry')}</button>
    </div>
  {/if}
  {#if ready}
    <div class='surface' hidden={switching}>
      {#key owner}
        <QuickNotes bind:this={editor} {notes} {save} {pin} added={note => enabled && note.visible} dismiss={hide}
          cloud={Boolean(owner && syncing)}
          readTabs={async () => (await initStore()).get(tabsKey)}
          writeTabs={(tabs: QuickTabs) => writePreference(tabsKey, tabs)}>
          {#snippet controls()}
            {@const pinLabel = t(pinned ? 'quickNotes.unpin' : 'quickNotes.pin')}
            <Tooltip portal position='bottom' content={pinLabel} class='quick-tip' delay={220}>
              <button class='window-control' type='button' aria-label={pinLabel} aria-pressed={pinned} onclick={togglePin}>
                {#if pinned}<PinOff size={16} />{:else}<Pin size={16} />{/if}
              </button>
            </Tooltip>
            <Tooltip portal position='bottom' content={`${t('quickNotes.hide')} · Esc`} class='quick-tip' delay={220}>
              <button class='window-control' type='button' aria-label={t('quickNotes.hide')} onclick={hide}><X size={17} /></button>
            </Tooltip>
          {/snippet}
        </QuickNotes>
      {/key}
    </div>
  {:else if !failure}
    <p role='status'>{t('common.loading')}</p>
  {/if}
</div>

<style>
  .quick-window { height: 100dvh; display: flex; flex-direction: column; border: 1px solid var(--border-color); }
  .surface { flex: 1; min-height: 0; }
  [role=alert] { color: var(--error-color); padding: 8px; }
</style>
