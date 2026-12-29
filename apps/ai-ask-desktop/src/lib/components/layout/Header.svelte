<script lang='ts'>
  /**
   * 头部栏组件
   *
   * 包含窗口控制按钮（最小化、最大化、关闭）和更新提示 Banner
   */
  import UpdateBanner from '$lib/components/common/UpdateBanner.svelte'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { EVENTS } from '$lib/utils/constants'
  import { desktopUpdate } from '$lib/utils/desktop-update.svelte'
  import { logger } from '$lib/utils/logger'
  import { Maximize2, Minimize2, Minus, RefreshCw, X } from '@lucide/svelte'
  import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
  import { onDestroy, onMount } from 'svelte'

  const t = i18n.t
  const appWindow = getCurrentWebviewWindow()

  // 窗口最大化状态
  let isMaximized = $state(false)

  // ============ 窗口控制 ============

  /**
   * 分发隐藏所有 WebView 的事件
   */
  function dispatchHideWebviews(): void {
    window.dispatchEvent(
      new CustomEvent(EVENTS.HIDE_ALL_WEBVIEWS, {
        detail: { markForRestore: true },
      }),
    )
  }

  /**
   * 关闭按钮 - 隐藏到系统托盘
   */
  async function handleClose(): Promise<void> {
    dispatchHideWebviews()
    try {
      await appWindow.hide()
    }
    catch (error) {
      logger.error('Failed to hide window', error)
    }
  }

  /**
   * 最小化到任务栏
   */
  async function handleMinimize(): Promise<void> {
    try {
      await appWindow.minimize()
    }
    catch (error) {
      logger.error('Failed to minimize window', error)
    }
  }

  /**
   * 切换最大化状态
   */
  async function toggleMaximize(): Promise<void> {
    try {
      await appWindow.toggleMaximize()
      isMaximized = await appWindow.isMaximized()
    }
    catch (error) {
      logger.error('Failed to toggle maximize window', error)
    }
  }

  /**
   * 双击标题栏切换最大化
   */
  function handleDoubleClick(event: MouseEvent): void {
    const target = event.target as HTMLElement
    // 确保不是在按钮区域双击
    if (target.closest('.header-right') || target.closest('button')) {
      return
    }
    toggleMaximize()
  }

  void desktopUpdate.initialize()

  onMount(async () => {
    // 初始化最大化状态
    try {
      isMaximized = await appWindow.isMaximized()
    }
    catch {
    // 忽略错误
    }
  })

  onDestroy(() => {
    desktopUpdate.dispose()
  })

  // 监听窗口大小变化更新最大化状态
  $effect(() => {
    const handleResize = async () => {
      try {
        isMaximized = await appWindow.isMaximized()
      }
      catch {
      // 忽略错误
      }
    }

    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('resize', handleResize)
    }
  })

</script>

<header class='header' data-tauri-drag-region ondblclick={handleDoubleClick} role='presentation'>
  <div class='header-left'>
    <button type='button' class='home' aria-label={t('app.name')} title={t('app.name')} onclick={() => appState.switchToWelcomeView()}>
      <img src='./favicon.png' alt='' width='26' height='26' />
      <span>{t('app.name')}</span>
    </button>
    {#if appState.currentView !== 'welcome'}<span class='divider'></span>{/if}
    {#if appState.currentView === 'chat' && appState.selectedPlatform}
      <img
        src={appState.selectedPlatform.icon}
        alt={appState.selectedPlatform.name}
        class='platform-icon'
        onerror={(e) => {
          const target = e.currentTarget as HTMLImageElement
          target.src
            = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2224%22 height=%2224%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22currentColor%22 stroke-width=%222%22 stroke-linecap=%22round%22 stroke-linejoin=%22round%22%3E%3Ccircle cx=%2212%22 cy=%2212%22 r=%2210%22/%3E%3C/svg%3E'
        }}
      />
      <h1 class='platform-name'>{appState.selectedPlatform.name}</h1>
    {:else if appState.currentView === 'knowledge'}
      <h1 class='platform-name'>{t('knowledge.title')}</h1>
    {:else if appState.currentView === 'gateway'}
      <h1 class='platform-name'>{t('gateway.title')}</h1>
    {:else if appState.currentView === 'translation'}
      <h1 class='platform-name'>{t('sidebar.translation')}</h1>
    {:else if appState.currentView === 'settings'}
      <h1 class='platform-name'>{t('settings.title')}</h1>
    {/if}
  </div>

  <div class='header-right'>
    {#if appState.currentView === 'chat' && appState.selectedPlatform}
      <button
        class='icon-btn'
        type='button'
        aria-label={t('header.refresh')}
        title={t('header.refresh')}
        onclick={() => window.dispatchEvent(new Event(EVENTS.REFRESH_CHAT))}
      >
        <RefreshCw size={15} />
      </button>
    {/if}
    <UpdateBanner />
    <!-- 最小化按钮 -->
    <button
      class='icon-btn'
      onclick={handleMinimize}
      type='button'
      title={t('header.minimize')}
      aria-label={t('header.minimize')}
    >
      <Minus size={16} />
    </button>
    <!-- 最大化/还原按钮 -->
    <button
      class='icon-btn'
      onclick={toggleMaximize}
      type='button'
      title={isMaximized ? t('header.restore') : t('header.maximize')}
      aria-label={isMaximized ? t('header.restore') : t('header.maximize')}
    >
      {#if isMaximized}
        <Minimize2 size={14} />
      {:else}
        <Maximize2 size={14} />
      {/if}
    </button>
    <!-- 关闭按钮 -->
    <button
      class='icon-btn hover-close'
      onclick={handleClose}
      type='button'
      title={t('header.close')}
      aria-label={t('header.close')}
    >
      <X size={16} />
    </button>
  </div>
</header>

<style>
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 48px;
    padding: 0 0.75rem;
    background-color: var(--bg-primary);
    border-bottom: 1px solid var(--border-color);
    flex-shrink: 0;
    user-select: none;
    -webkit-user-select: none;
    /* Enable window dragging for the entire header */
    -webkit-app-region: drag;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    flex: 1;
    min-width: 0;
  }

  .platform-icon {
    width: 20px;
    height: 20px;
    border-radius: 4px;
    object-fit: contain;
    background: white;
    flex-shrink: 0;
  }

  .platform-name {
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--text-primary);
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .home {
    display: inline-flex; align-items: center; flex-shrink: 0; gap: 9px;
    border: 0; border-radius: var(--radius-field); padding: 4px 9px 4px 5px;
    font-size: 15px; font-weight: 680; letter-spacing: -.025em;
    color: var(--text-primary); background: transparent; cursor: pointer;
  }
  .home:hover { background: var(--bg-tertiary); }
  .home img { border-radius: 7px; }
  .divider { width: 1px; height: 18px; background: var(--border-color); margin-right: 5px; }
  .header-left > :not(button) { pointer-events: none; }
  .header-left { -webkit-app-region: drag; }
  @media (max-width: 580px) {
    .home span, .divider { display: none; }
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    /* Disable drag for button area - CRITICAL */
    -webkit-app-region: no-drag;
  }

  .icon-btn {
    width: 34px;
    height: 32px;
    min-width: 28px;
    min-height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    border-radius: var(--radius-field);
    transition: all 0.15s ease;
    padding: 0;
    /* Force no-drag on buttons - CRITICAL */
    -webkit-app-region: no-drag !important;
    position: relative;
    z-index: 10;
  }

  .icon-btn:hover {
    color: var(--text-primary);
    background-color: var(--bg-secondary);
  }

  .icon-btn:active {
    transform: scale(0.92);
  }

  .hover-close:hover {
    background-color: var(--error-tint);
    color: var(--error-color);
  }
</style>
