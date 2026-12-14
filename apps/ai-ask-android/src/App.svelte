<script lang='ts'>
  import type { WidgetTarget } from '$lib/native'
  import type { PluginListenerHandle } from '@capacitor/core'
  import type { Locale } from 'ai-ask-shared/i18n'
  import { errorText, getData } from '$lib/cloud'
  import CloudSettings from '$lib/CloudSettings.svelte'
  import { MOBILE } from '$lib/constants'
  import { notePreviews } from '$lib/home'
  import ModelPlatforms from '$lib/ModelPlatforms.svelte'
  import { NoteWidgets } from '$lib/native'
  import NotesPage from '$lib/NotesPage.svelte'
  import WidgetTask from '$lib/WidgetTask.svelte'
  import { Workspace } from '$lib/workspace.svelte'
  import { App as NativeApp } from '@capacitor/app'
  import { capacitor } from '@h-ai/capacitor'
  import { Cloud, CloudAlert, Layers3, NotebookPen, RefreshCw } from '@lucide/svelte'
  import { i18n, SUPPORTED_LOCALES } from 'ai-ask-shared/i18n'
  import { onMount, untrack } from 'svelte'

  const t = i18n.t
  const workspace = new Workspace()
  const tabs = [
    { id: 'notes', label: 'android.tabs.notes', icon: NotebookPen },
    { id: 'models', label: 'android.tabs.models', icon: Layers3 },
    { id: 'sync', label: 'android.tabs.sync', icon: Cloud },
  ] as const
  let tab = $state<(typeof tabs)[number]['id']>('notes')
  let loadError = $state('')
  let notesPage = $state<NotesPage>()
  let noteId = $state('')
  let widgetError = $state(false)
  let foreground = $state(!document.hidden)
  let nativeActive = $state(true)
  let background = $state(false)
  let taskRequest = $state.raw<WidgetTarget>()
  let taskSheet = $state<WidgetTask>()
  const accountScope = $derived(workspace.ready ? workspace.scope : null)
  const widgetNotes = $derived(workspace.library.notes)
  const watchedScope = $derived((foreground && nativeActive) || background ? accountScope : null)
  let models: ModelPlatforms | undefined = $state()

  async function initialize() {
    loadError = ''
    try {
      await workspace.initialize()
      const saved = getData(await capacitor.preferences.get('locale'))
      const locale = SUPPORTED_LOCALES.find(item => item.code === saved)?.code ?? i18n.detectLocale()
      await i18n.locale.set(locale)
    }
    catch (error) {
      loadError = errorText(error, 'android.loadFailed')
    }
  }

  async function setLocale(locale: Locale) {
    await i18n.locale.set(locale)
    getData(await capacitor.preferences.set('locale', locale))
  }

  function navigate(next: typeof tab) {
    noteId = ''
    tab = next
  }

  async function goBack() {
    if (notesPage?.back())
      return
    if (taskRequest) {
      taskSheet?.back()
      return
    }
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
    if (dialog) {
      dialog.close()
      return
    }
    if (tab === 'models' && await models?.back())
      return
    if (noteId || tab !== 'notes') {
      navigate('notes')
      return
    }
    void NativeApp.minimizeApp()
  }

  $effect(() => {
    document.documentElement.lang = i18n.locale.get()
  })

  $effect(() => {
    if (!workspace.ready || !capacitor.isNative())
      return
    // 单任务 Activity 冷启动时，原生侧会保留事件，直到工作区归属确认。
    const handle = NoteWidgets.addListener('openNote', (target) => {
      navigate('notes')
      taskRequest = undefined
      if (target.owner !== (workspace.scope ?? ''))
        return
      if (target.action === 'open')
        noteId = target.id
      else
        taskRequest = target
    })
    const stopped = NoteWidgets.addListener('syncStopped', () => {
      background = false
    })
    return () => {
      void handle.then(listener => listener.remove())
      void stopped.then(listener => listener.remove())
    }
  })

  $effect(() => {
    if (taskRequest && taskRequest.owner !== (workspace.scope ?? ''))
      taskRequest = undefined
  })

  $effect(() => {
    if (capacitor.isNative())
      void NoteWidgets.overlay({ visible: Boolean(taskRequest) })
  })

  $effect(() => {
    if (!workspace.ready || !capacitor.isNative())
      return
    const enabled = Boolean(accountScope)
    if (enabled && !nativeActive)
      return
    void NoteWidgets.background({ enabled }).then(() => {
      background = enabled
    }, () => {
      background = false
    })
  })

  async function closeTask() {
    const closing = taskRequest
    try {
      await NativeApp.minimizeApp()
    }
    finally {
      if (closing === taskRequest)
        taskRequest = undefined
    }
  }

  $effect(() => {
    if (!workspace.ready || !capacitor.isNative())
      return
    const owner = accountScope ?? ''
    const notes = notePreviews(widgetNotes)
    void NoteWidgets.publish({ owner, notes, locale: i18n.locale.get() }).then(() => {
      widgetError = false
    }, () => {
      widgetError = true
    })
  })

  $effect(() => {
    if (watchedScope) {
      return untrack(() => {
        workspace.scheduleSync()
        return workspace.watchChanges()
      })
    }
  })

  onMount(() => {
    void initialize()
    const visibility = () => {
      foreground = !document.hidden
    }
    document.addEventListener('visibilitychange', visibility)
    const handles: Promise<PluginListenerHandle>[] = []
    if (capacitor.isNative()) {
      handles.push(NativeApp.addListener('backButton', goBack))
      handles.push(NativeApp.addListener('appStateChange', ({ isActive }) => {
        nativeActive = isActive
      }))
    }
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      void Promise.allSettled(handles.map(async handle => (await handle).remove()))
    }
  })
</script>

{#if taskRequest}
  {#key taskRequest}
    <WidgetTask bind:this={taskSheet} request={taskRequest} {workspace} close={closeTask} />
  {/key}
{:else}
  <div class='app-shell'>
    {#if tab !== 'models'}
      <header class='brand-bar'>
        <img src='./favicon.png' alt='' width='30' height='30' />
        <span>{MOBILE.title}</span>
        {#if workspace.account}
          <button type='button' class='brand-status' class:warn={workspace.syncError} onclick={() => navigate('sync')} aria-label={t('android.tabs.sync')}>
            {#if workspace.syncError}
              <CloudAlert size={17} />{t('desktopNotes.sync.autoSyncError')}
            {:else if workspace.syncing}
              <RefreshCw size={16} />{t('desktopNotes.sync.syncing')}
            {:else}
              <Cloud size={17} />{t('android.tabs.sync')}
            {/if}
          </button>
        {/if}
      </header>
    {/if}

    <main class='page' class:models-page={tab === 'models'}>
      {#if loadError}
        <p class='notice error' role='alert'>{loadError}</p>
        <button class='secondary' onclick={initialize}>{t('android.retry')}</button>
      {:else if !workspace.ready}
        <p class='notice' role='status'>{t('android.loading')}</p>
      {:else if tab === 'models'}
        <ModelPlatforms {workspace} bind:this={models} />
      {:else if tab === 'notes'}
        {#if widgetError}<p class='notice error' role='alert'>{t('android.notes.widgetError')}</p>{/if}
        <NotesPage bind:this={notesPage} {workspace} bind:noteId onsync={() => navigate('sync')} />
      {:else}
        <CloudSettings {workspace} {setLocale} />
      {/if}
    </main>

    <nav class='bottom-nav' aria-label={t('android.navigation')}>
      {#each tabs as item (item.id)}
        <button type='button' class:active={tab === item.id} aria-current={tab === item.id ? 'page' : undefined} onclick={() => navigate(item.id)}>
          <span><item.icon size={22} strokeWidth={1.9} /></span>
          {t(item.label)}
        </button>
      {/each}
    </nav>
  </div>
{/if}
