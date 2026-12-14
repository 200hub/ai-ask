<script lang='ts'>
  import LoadingSpinner from '$lib/components/common/LoadingSpinner.svelte'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { ChatWebviews } from '$lib/utils/chat-webviews'
  import { calculateChildWebviewBounds } from '$lib/utils/childWebview'
  import { EVENTS } from '$lib/utils/constants'
  import { logger } from '$lib/utils/logger'
  import { createProxySignature, resolveProxyUrl } from '$lib/utils/proxy'
  import { WebviewReflowScheduler, WebviewWindowEventManager } from '$lib/utils/webview-events'
  import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
  import { onMount, untrack } from 'svelte'

  const t = i18n.t
  const mainWindow = getCurrentWebviewWindow()
  const events = new WebviewWindowEventManager('AIChatPage')
  const reflow = new WebviewReflowScheduler()
  const views = new ChatWebviews(() => calculateChildWebviewBounds(mainWindow))
  let signature = createProxySignature(configStore.config.proxy)
  let suspended = false
  let generation = 0
  let failed = $state(false)

  function hide() {
    generation++
    appState.setWebviewLoading(false)
    void views.deactivate().catch(error => logger.warn('Failed to hide chat webview', error))
  }

  async function show(reload = false) {
    const platform = appState.selectedPlatform
    if (suspended || !platform || appState.currentView !== 'chat')
      return

    const request = ++generation
    failed = false
    appState.setWebviewLoading(true)
    try {
      await views.activate(platform, resolveProxyUrl(configStore.config.proxy), reload)
    }
    catch (error) {
      if (request === generation) {
        failed = true
        logger.error('Failed to show chat webview', error)
      }
    }
    finally {
      if (request === generation)
        appState.setWebviewLoading(false)
    }
  }

  // 只订阅平台、页面和代理。创建窗口或加载完成不应再次发起切换。
  $effect(() => {
    const platform = appState.selectedPlatform
    const active = appState.currentView === 'chat' && platform?.id && platform.url
    const next = createProxySignature(configStore.config.proxy)
    untrack(() => {
      if (next !== signature) {
        signature = next
        void views.closeAll()
      }
      if (active)
        void show()
      else
        hide()
    })
  })

  function suspend() {
    suspended = true
    hide()
  }

  function restore() {
    if (suspended) {
      suspended = false
      void show()
    }
  }

  function resize(size?: { width: number, height: number }) {
    if (size && (!size.width || !size.height)) {
      suspend()
      return
    }
    if (size && suspended)
      restore()
    reflow.schedule({}, () => {
      void views.resize().catch(error => logger.warn('Failed to resize chat webview', error))
    })
  }

  function onHide(event: Event) {
    if ((event as CustomEvent).detail?.markForRestore === false) {
      suspended = false
      hide()
    }
    else {
      suspend()
    }
  }

  function reload() {
    suspended = false
    void show(true)
  }

  onMount(() => {
    const onResize = () => resize()
    window.addEventListener(EVENTS.REFRESH_CHAT, reload)
    window.addEventListener(EVENTS.HIDE_ALL_WEBVIEWS, onHide)
    window.addEventListener('resize', onResize)
    void events.register(mainWindow, {
      onResize: resize,
      onMove: onResize,
      onFocus: restore,
      onClose: () => views.closeAll(),
      onHideWebviews: suspend,
      onMinimizedOrHidden: suspend,
      onRestoredOrShown: restore,
      onRestoreWebviews: restore,
    })
    return () => {
      generation++
      window.removeEventListener(EVENTS.REFRESH_CHAT, reload)
      window.removeEventListener(EVENTS.HIDE_ALL_WEBVIEWS, onHide)
      window.removeEventListener('resize', onResize)
      events.dispose()
      void views.closeAll()
    }
  })
</script>

<div class='chat-container'>
  {#if !appState.selectedPlatform}
    <p>{t('chat.selectPlatform')}</p>
  {:else if appState.webviewLoading}
    <LoadingSpinner size='large' message={t('chat.loading')} />
  {:else if failed}
    <p role='alert'>{t('chat.loadErrorMessage')}</p>
    <button type='button' class='btn-secondary' onclick={reload}>{t('chat.reload')}</button>
  {/if}
</div>

<style>
  .chat-container {
    width: 100%;
    height: 100%;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 1rem;
    background: var(--bg-primary);
  }
</style>
