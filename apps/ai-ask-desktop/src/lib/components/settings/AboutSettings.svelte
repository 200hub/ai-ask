<script lang='ts'>
  import UpdateBanner from '$lib/components/common/UpdateBanner.svelte'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  /**
   * 关于页面组件
   */
  import { APP_INFO } from '$lib/utils/constants'
  import { desktopUpdate } from '$lib/utils/desktop-update.svelte'
  import { logger } from '$lib/utils/logger'
  import { Bot, Languages, Palette, Settings2 } from '@lucide/svelte'
  import { openUrl } from '@tauri-apps/plugin-opener'

  const t = i18n.t

  /**
   * 打开GitHub仓库
   */
  async function openRepository() {
    try {
      await openUrl(APP_INFO.repository)
    }
    catch (error) {
      logger.error('Failed to open repository', error)
    }
  }

  /**
   * 打开调试页面
   */
  function openDebugPage() {
    logger.info('Opening debug page')
    appState.switchToDebugView()
  }

  /**
   * 打开缺陷反馈页面（GitHub Issues）
   */
  async function openIssueTracker() {
    const target = APP_INFO.issues ?? `${APP_INFO.repository}/issues`
    try {
      await openUrl(target)
    }
    catch (error) {
      logger.error('Failed to open issues page', error)
    }
  }

</script>

<div class='about-section'>
  <!-- 应用信息 -->
  <div class='app-info-card'>
    <img class='app-logo' src='./favicon.png' alt='' width='54' height='54' />
    <h1 class='app-name'>{APP_INFO.name}</h1>
    <p class='app-version'>
      {t('about.version')}: {desktopUpdate.version}

    </p>
    <p class='app-description'>{t('about.description')}</p>
  </div>

  <!-- 更新信息 -->
  <div class='info-card update-card'>
    <h3 class='card-title'>{t('about.updateTitle')}</h3>
    <UpdateBanner compact={false} />
  </div>

  <!-- 功能特性 -->
  <div class='info-card'>
    <h3 class='card-title'>{t('about.features')}</h3>
    <div class='features-list'>
      <div class='feature-item'>
        <Bot size={19} />
        <span class='feature-text'>{t('about.feature1')}</span>
      </div>
      <div class='feature-item'>
        <Languages size={19} />
        <span class='feature-text'>{t('about.feature2')}</span>
      </div>
      <div class='feature-item'>
        <Settings2 size={19} />
        <span class='feature-text'>{t('about.feature3')}</span>
      </div>
      <div class='feature-item'>
        <Palette size={19} />
        <span class='feature-text'>{t('about.feature4')}</span>
      </div>
    </div>
  </div>

  <!-- 开源信息 -->
  <div class='info-card'>
    <h3 class='card-title'>{t('about.openSource')}</h3>
    <div class='opensource-info'>
      <p class='info-text'>{t('about.license')}</p>
      <div class='link-group'>
        <button class='link-btn' onclick={openRepository}>
          <svg
            class='link-icon'
            fill='none'
            stroke='currentColor'
            viewBox='0 0 24 24'
          >
            <path
              stroke-linecap='round'
              stroke-linejoin='round'
              stroke-width='2'
              d='M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14'
            />
          </svg>
          {t('about.visitRepository')}
        </button>
        <button class='link-btn secondary' onclick={openIssueTracker}>
          <svg
            class='link-icon'
            fill='none'
            stroke='currentColor'
            viewBox='0 0 24 24'
          >
            <path
              stroke-linecap='round'
              stroke-linejoin='round'
              stroke-width='2'
              d='M18 10a6 6 0 11-12 0 6 6 0 0112 0z'
            />
            <path
              stroke-linecap='round'
              stroke-linejoin='round'
              stroke-width='2'
              d='M12 14v2m0-8h.01'
            />
          </svg>
          {t('about.reportIssueButton')}
        </button>
      </div>
      <p class='info-text muted'>{t('about.reportIssueDescription')}</p>
    </div>
  </div>

  <!-- 开发者选项 -->
  {#if import.meta.env.DEV}
    <div class='info-card'>
      <h3 class='card-title'>{t('about.developer')}</h3>
      <div class='developer-options'>
        <button class='debug-btn' onclick={openDebugPage}>
          <svg
            class='debug-icon'
            fill='none'
            stroke='currentColor'
            viewBox='0 0 24 24'
          >
            <path
              stroke-linecap='round'
              stroke-linejoin='round'
              stroke-width='2'
              d='M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4'
            />
          </svg>
          {t('about.debugInjection')}
        </button>
      </div>
    </div>
  {/if}

  <!-- 版权信息 -->
  <div class='copyright'>
    <p>© 2025 {APP_INFO.name}. {t('about.copyright')}.</p>
  </div>
</div>

<style>
  .about-section { display: grid; gap: 18px; font-size: var(--hai-font-size-sm); line-height: 1.6; }
  .app-info-card { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 2px 16px; }
  .app-logo { grid-row: span 2; border-radius: 14px; }
  .app-name { font-size: var(--hai-font-size-2xl); line-height: 1.2; letter-spacing: -.03em; }
  .app-version { grid-column: 2; color: var(--text-secondary); }
  .app-description { grid-column: 1 / -1; color: var(--text-secondary); margin-top: 10px; }
  .info-card { background: var(--bg-primary); padding: 20px; }
  .card-title { font-size: 16px; margin: 0 0 12px; }
  .opensource-info, .info-text { color: var(--text-secondary); overflow-wrap: anywhere; }
  .muted, .copyright { font-size: 13px; color: var(--text-tertiary); }
  .link-group { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
  .link-btn, .debug-btn { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; border-radius: var(--radius-field); padding: 8px 14px; font-size: 14px; border: 1px solid var(--border-color); background: var(--bg-primary); color: var(--text-primary); }
  .link-btn:hover, .debug-btn:hover { background: var(--accent-soft); color: var(--accent-color); }
  .link-icon, .debug-icon { width: 16px; height: 16px; }
  .features-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr)); gap: 14px; }
  .feature-item { display: flex; align-items: center; gap: 10px; }
  .feature-item :global(svg) { color: var(--accent-color); flex: none; }
  .copyright { display: flex; flex-direction: column; gap: 10px; align-items: center; }
</style>
