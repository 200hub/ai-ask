import type { AIPlatform, TranslationPlatform } from '$lib/types/platform'
import { appState } from '$lib/stores/app.svelte'
import { configStore } from '$lib/stores/config.svelte'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { onMount, untrack } from 'svelte'
import { calculateChildWebviewBounds } from './childWebview'
import { EVENTS } from './constants'
import { logger } from './logger'
import { PlatformWebviews } from './platform-webviews'
import { createProxySignature, resolveProxyUrl } from './proxy'
import { WebviewReflowScheduler, WebviewWindowEventManager } from './webview-events'

/**
 * 挂接平台页的显示、隐藏和恢复事件。只有最后选中的平台能更新页面状态。
 * @returns 用户主动刷新当前平台的回调。
 * @example const reload = connectPlatformPage('chat', () => appState.selectedPlatform, updateStatus)
 */
export function connectPlatformPage(
  page: 'chat' | 'translation',
  selected: () => AIPlatform | TranslationPlatform | null,
  status: (state: 'idle' | 'loading' | 'failed') => void,
) {
  const mainWindow = getCurrentWebviewWindow()
  const events = new WebviewWindowEventManager(page)
  const reflow = new WebviewReflowScheduler()
  let focused = true
  const views = new PlatformWebviews(
    () => calculateChildWebviewBounds(mainWindow),
    page === 'chat' ? 'ai-chat' : 'translator',
    () => page === 'chat' || focused,
  )
  let signature = createProxySignature(configStore.config.proxy)
  let suspended = false
  let generation = 0

  function hide() {
    generation++
    status('idle')
    void views.deactivate().catch(error => logger.warn('Failed to hide platform webview', error))
  }

  async function show(reload = false) {
    const platform = selected()
    if (suspended || !platform?.enabled || appState.currentView !== page)
      return

    const request = ++generation
    status('loading')
    try {
      await views.activate(platform, resolveProxyUrl(configStore.config.proxy), reload)
      if (request === generation)
        status('idle')
    }
    catch (error) {
      if (request === generation) {
        status('failed')
        logger.error('Failed to show platform webview', { page, error })
      }
    }
  }

  $effect(() => {
    const platform = selected()
    const active = appState.currentView === page && platform?.enabled && platform.id && platform.url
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
      void views.resize().catch(error => logger.warn('Failed to resize platform webview', error))
    })
  }

  function onHide(event: Event) {
    suspended = (event as CustomEvent).detail?.markForRestore !== false
    hide()
  }

  function reload() {
    void show(true)
  }

  onMount(() => {
    const onResize = () => resize()
    const onRequest = () => void show(page === 'chat')
    const requestEvent = page === 'chat' ? EVENTS.REFRESH_CHAT : EVENTS.ENSURE_TRANSLATION_VISIBLE
    window.addEventListener(requestEvent, onRequest)
    window.addEventListener(EVENTS.HIDE_ALL_WEBVIEWS, onHide)
    window.addEventListener('resize', onResize)
    void events.register(mainWindow, {
      // 首次等待结束后仍在加载的站点，只有在收到明确的联网失败事件时才再检查一次。
      onInitialFailure: (id) => {
        const platform = selected()
        if (platform && views.isShowing(platform.id, id))
          void show()
      },
      onResize: resize,
      onMove: onResize,
      onFocus: () => {
        focused = true
        restore()
      },
      onBlur: () => { focused = false },
      onClose: () => views.closeAll(),
      onHideWebviews: suspend,
      onMinimizedOrHidden: suspend,
      onRestoredOrShown: restore,
      onRestoreWebviews: restore,
    }).then((initialFocus) => { focused = initialFocus })
    return () => {
      generation++
      window.removeEventListener(requestEvent, onRequest)
      window.removeEventListener(EVENTS.HIDE_ALL_WEBVIEWS, onHide)
      window.removeEventListener('resize', onResize)
      events.dispose()
      void views.closeAll()
    }
  })

  return reload
}
