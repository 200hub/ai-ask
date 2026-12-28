<script lang='ts'>
  import type { PluginListenerHandle } from '@capacitor/core'
  import type { Locale } from 'ai-ask-shared/i18n'
  import { androidUpdate } from '$lib/android-update.svelte'
  import { errorText, getData } from '$lib/cloud'
  import { MOBILE } from '$lib/constants'
  import ModelPlatforms from '$lib/ModelPlatforms.svelte'
  import { NoteWidgets } from '$lib/native'
  import NotesPage from '$lib/NotesPage.svelte'
  import SettingsPage from '$lib/SettingsPage.svelte'
  import { appearance } from '$lib/theme.svelte'
  import { translationPreferences } from '$lib/translation.svelte'
  import TranslationPage from '$lib/TranslationPage.svelte'
  import UpdatePrompt from '$lib/UpdatePrompt.svelte'
  import { loadLanguage, publishWidgets, watchWorkspace } from '$lib/widgetBridge'
  import { hostWidgetSync } from '$lib/widgetSync'
  import { Workspace } from '$lib/workspace.svelte'
  import { App as NativeApp } from '@capacitor/app'
  import { capacitor } from '@h-ai/capacitor'
  import { BottomNav } from '@h-ai/ui/components/compounds/index'
  import { Cloud, CloudAlert, Languages, Layers3, LayoutGrid, NotebookPen, RefreshCw, Settings, SquarePen } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { onMount, tick, untrack } from 'svelte'

  const t = i18n.t
  const workspace = new Workspace()
  const tabs = $derived([
    { id: 'notes', label: t('android.tabs.notes'), icon: notesIcon },
    { id: 'quick', label: t('quickNotes.title'), icon: quickIcon },
    { id: 'models', label: t('android.tabs.models'), icon: modelIcon },
    { id: 'translation', label: t('translation.title'), icon: translateIcon },
    { id: 'settings', label: t('settings.title'), icon: settingsIcon },
  ] as const)
  let tab = $state<(typeof tabs)[number]['id']>('notes')
  let loadError = $state('')
  let notesPage = $state<NotesPage>()
  let quickPage = $state<{ flush: () => Promise<void>, newTab: () => Promise<void>, focusEditor: () => Promise<void> }>()
  let startNew = $state(false)
  let noteId = $state('')
  let widgetError = $state(false)
  let initialized = $state(false)
  const accountScope = $derived(workspace.ready ? workspace.scope : null)
  const widgetNotes = $derived(workspace.library.notes)
  const activeNote = $derived(tab === 'notes' && noteId && widgetNotes.find(note => note.id === noteId && note.deleted_at === null))
  let models: ModelPlatforms | undefined = $state()
  let translation = $state<TranslationPage>()
  const website = $derived(tab === 'models' || tab === 'translation')

  async function initialize() {
    loadError = ''
    try {
      await workspace.initialize()
      void translationPreferences.load()
      await Promise.all([loadLanguage(), appearance.load()])
      initialized = true
    }
    catch (error) {
      loadError = errorText(error, 'android.loadFailed')
    }
  }

  async function setLocale(locale: Locale) {
    await i18n.locale.set(locale)
    getData(await capacitor.preferences.set('locale', locale))
  }

  async function navigate(next: typeof tab, id = '', create = false) {
    if (quickPage) {
      if (next === 'quick') {
        await (create ? quickPage.newTab() : quickPage.focusEditor())
        return
      }
      try {
        await quickPage.flush()
      }
      catch {
        // 编辑器保留当前草稿和重试入口。
        return
      }
    }
    startNew = create
    noteId = id
    tab = next
  }

  async function pinQuickNote(id: string) {
    const owner = workspace.scope
    const permission = await NoteWidgets.shortcutPermission()
    if (owner !== workspace.scope)
      return
    if (permission.xiaomi && !permission.confirmed) {
      await navigate('notes', id)
      await tick()
      await notesPage?.pin()
      return
    }
    await publishWidgets(workspace)
    await NoteWidgets.pin({ id, owner: owner ?? '' })
  }

  async function goBack() {
    if (notesPage?.back())
      return
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
    if (dialog) {
      dialog.close()
      return
    }
    if (website) {
      const current = tab
      const page = current === 'models' ? models : translation
      if (await page?.back() || tab !== current)
        return
    }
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
    if (initialized)
      return untrack(() => androidUpdate.start())
  })

  $effect(() => {
    if (!workspace.ready || !capacitor.isNative())
      return
    const stop = watchWorkspace(workspace, () => {
      widgetError = true
    })
    const handle = NoteWidgets.addListener('openNote', (target) => {
      if (target.action !== 'open' || target.owner !== (workspace.scope ?? ''))
        return
      void navigate('notes', target.id)
    })
    const quick = NoteWidgets.addListener('quickNotes', ({ create }) => {
      if (!document.querySelector('dialog[open]'))
        void navigate('quick', '', create)
    })
    return () => {
      stop()
      void handle.then(listener => listener.remove())
      void quick.then(listener => listener.remove())
    }
  })

  $effect(() => {
    if (!workspace.ready || !capacitor.isNative())
      return
    void publishWidgets(workspace).then(() => {
      widgetError = false
    }, () => {
      widgetError = true
    })
  })

  $effect(() => {
    // 进程存活时沿用现有订阅，后台限频和回前台补拉统一由 watchSyncChanges 处理。
    if (accountScope) {
      return untrack(() => {
        workspace.scheduleSync()
        return workspace.watchChanges()
      })
    }
  })

  onMount(() => {
    const stop = hostWidgetSync(workspace, initialize)
    const handles: Promise<PluginListenerHandle>[] = []
    if (capacitor.isNative()) {
      handles.push(NativeApp.addListener('backButton', goBack))
      handles.push(NativeApp.addListener('pause', () => {
        void quickPage?.flush().catch(() => {})
      }))
    }
    return () => {
      stop?.()
      void Promise.allSettled(handles.map(async handle => (await handle).remove()))
    }
  })
</script>

{#snippet notesIcon()}<NotebookPen size={22} />{/snippet}
{#snippet quickIcon()}<SquarePen size={22} />{/snippet}
{#snippet modelIcon()}<Layers3 size={22} />{/snippet}
{#snippet translateIcon()}<Languages size={22} />{/snippet}
{#snippet settingsIcon()}<Settings size={22} />{/snippet}

<div class='app-shell'>
  {#if !website && tab !== 'quick'}
    <header class='brand-bar' class:note-header={Boolean(activeNote)}>
      <img src='./favicon.png' alt='' width='30' height='30' />
      <span class='brand-title'>{MOBILE.title}</span>
      {#if activeNote}
        <button type='button' class='primary pin-widget' onclick={() => notesPage?.pin()}>
          <LayoutGrid size={17} />{t('android.notes.pin')}
        </button>
      {/if}
      {#if workspace.account}
        <button type='button' class='brand-status' class:warn={workspace.syncError} onclick={() => navigate('settings')} aria-label={t('android.sync.label')}>
          {#if workspace.syncError}
            <CloudAlert size={17} /><span>{t('desktopNotes.sync.autoSyncError')}</span>
          {:else if workspace.syncing}
            <RefreshCw size={16} /><span>{t('desktopNotes.sync.syncing')}</span>
          {:else}
            <Cloud size={17} /><span>{t('android.sync.label')}</span>
          {/if}
        </button>
      {/if}
    </header>
  {/if}

  {#if androidUpdate.prompt && !androidUpdate.pending}
    <UpdatePrompt />
  {/if}

  <main class='page' class:website-page={website} class:quick-page={tab === 'quick'}>
    {#if loadError}
      <p class='notice error' role='alert'>{loadError}</p>
      <button class='secondary' onclick={initialize}>{t('android.retry')}</button>
    {:else if !workspace.ready}
      <p class='notice' role='status'>{t('android.loading')}</p>
    {:else if tab === 'quick'}
      {#await import('./lib/QuickNotesPage.svelte')}
        <p class='notice' role='status'>{t('common.loading')}</p>
      {:then module}
        {#key accountScope}
          <module.default {workspace} {startNew} pin={pinQuickNote} bind:this={quickPage} />
        {/key}
      {:catch}
        <p class='notice error' role='alert'>{t('errors.loadFailed')}</p>
      {/await}
    {:else if tab === 'models'}
      <ModelPlatforms {workspace} bind:this={models} />
    {:else if tab === 'translation'}
      <TranslationPage bind:this={translation} />
    {:else if tab === 'notes'}
      {#if widgetError}<p class='notice error' role='alert'>{t('android.notes.widgetError')}</p>{/if}
      <NotesPage bind:this={notesPage} {workspace} bind:noteId onsync={() => navigate('settings')} />
    {:else}
      <SettingsPage {workspace} {setLocale} />
    {/if}
  </main>

  <div class='bottom-nav' role='group' aria-label={t('android.navigation')}>
    <BottomNav items={[...tabs]} active={tab} safeArea={false} onchange={(id) => {
      const selected = tabs.find(item => item.id === id)
      if (selected)
        void navigate(selected.id)
    }} />
  </div>
</div>
