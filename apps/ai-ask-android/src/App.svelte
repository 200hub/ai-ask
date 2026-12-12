<script lang='ts'>
  import type { PluginListenerHandle } from '@capacitor/core'
  import type { Locale } from 'ai-ask-shared/i18n'
  import { errorText, getData } from '$lib/cloud'
  import CloudSettings from '$lib/CloudSettings.svelte'
  import { MOBILE } from '$lib/constants'
  import ModelPlatforms from '$lib/ModelPlatforms.svelte'
  import NotesPage from '$lib/NotesPage.svelte'
  import { Workspace } from '$lib/workspace.svelte'
  import { App as NativeApp } from '@capacitor/app'
  import { capacitor } from '@h-ai/capacitor'
  import { Cloud, Layers3, NotebookPen } from '@lucide/svelte'
  import { i18n, SUPPORTED_LOCALES } from 'ai-ask-shared/i18n'
  import { onMount, untrack } from 'svelte'

  const t = i18n.t
  const workspace = new Workspace()
  const tabs = [
    { id: 'models', label: 'android.tabs.models', icon: Layers3 },
    { id: 'notes', label: 'android.tabs.notes', icon: NotebookPen },
    { id: 'sync', label: 'android.tabs.sync', icon: Cloud },
  ] as const
  let tab = $state<(typeof tabs)[number]['id']>('models')
  let loadError = $state('')
  let editing = $state(false)
  let foreground = $state(!document.hidden)
  let nativeActive = $state(true)
  const watchedScope = $derived(foreground && nativeActive && workspace.ready ? workspace.scope : null)
  let models: ModelPlatforms | undefined = $state()
  let notes: NotesPage | undefined = $state()

  async function initialize() {
    loadError = ''
    try {
      await workspace.initialize()
      const saved = getData(await capacitor.preferences.get('locale'))
      const locale = SUPPORTED_LOCALES.find(item => item.code === saved)?.code ?? i18n.detectLocale()
      await i18n.locale.set(locale)
      workspace.scheduleSync()
    }
    catch (error) {
      loadError = errorText(error, 'android.loadFailed')
    }
  }

  async function setLocale(locale: Locale) {
    await i18n.locale.set(locale)
    getData(await capacitor.preferences.set('locale', locale))
  }

  async function goBack() {
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
    if (dialog) {
      dialog.close()
      return
    }
    if ((tab === 'notes' && notes?.back()) || (tab === 'models' && await models?.back()))
      return
    if (tab !== 'models') {
      tab = 'models'
      return
    }
    void NativeApp.minimizeApp()
  }

  $effect(() => {
    document.documentElement.lang = i18n.locale.get()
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

<div class='app-shell'>
  {#if tab !== 'models'}
    <header class='brand-bar'>
      <img src='./favicon.png' alt='' width='30' height='30' />
      <span>{MOBILE.title}</span>
      {#if workspace.account}
        <div class='brand-status' aria-label={t(workspace.syncError ? 'android.sync.syncFailed' : 'android.sync.connected')}>
          <Cloud size={18} />
          <span class:warn={workspace.syncError}> </span>
        </div>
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
      <NotesPage {workspace} bind:this={notes} bind:editing />
    {:else}
      <CloudSettings {workspace} {setLocale} />
    {/if}
  </main>

  {#if !editing}
    <nav class='bottom-nav' aria-label={t('android.navigation')}>
      {#each tabs as item (item.id)}
        <button type='button' class:active={tab === item.id} aria-current={tab === item.id ? 'page' : undefined} onclick={() => { tab = item.id }}>
          <span><item.icon size={22} strokeWidth={1.9} /></span>
          {t(item.label)}
        </button>
      {/each}
    </nav>
  {/if}
</div>
