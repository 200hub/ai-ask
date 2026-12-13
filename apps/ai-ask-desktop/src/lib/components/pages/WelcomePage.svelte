<script lang='ts'>
  import { i18n } from '$lib/i18n'
  import { configStore } from '$lib/stores/config.svelte'
  import { APP_INFO } from '$lib/utils/constants'
  /**
   * 欢迎页面组件 - 显示应用介绍和快捷键提示
   */
  import { Globe, Keyboard, Zap } from '@lucide/svelte'

  const t = i18n.t

  const features = [
    {
      icon: Zap,
      titleKey: 'welcome.features.quickTitle',
      descriptionKey: 'welcome.features.quickDescription',
    },
    {
      icon: Keyboard,
      titleKey: 'welcome.features.hotkeyTitle',
      descriptionKey: 'welcome.features.hotkeyDescription',
      needsShortcut: true,
    },
    {
      icon: Globe,
      titleKey: 'welcome.features.translationTitle',
      descriptionKey: 'welcome.features.translationDescription',
    },
  ]
</script>

<div class='welcome'>
  <div class='content'>
    <header>
      <img src='./favicon.png' alt='' width='56' height='56' />
      <div>
        <h1>{APP_INFO.name} <small>v{APP_INFO.version}</small></h1>
        <p>{t('app.description')}</p>
      </div>
    </header>
    <section>
      {#each features as feature (feature.titleKey)}
        <div class='feature'>
          <feature.icon size={21} aria-hidden='true' />
          <h2>{t(feature.titleKey)}</h2>
          <p>{feature.needsShortcut
            ? i18n.format(feature.descriptionKey, {
              shortcut: configStore.config.globalHotkey.replace('CommandOrControl', 'Ctrl/Cmd').replaceAll('+', ' + '),
            })
            : t(feature.descriptionKey)}</p>
        </div>
      {/each}
    </section>
    <h2>{t('welcome.tipsTitle')}</h2>
    <ol>
      {#each [1, 2, 3] as step (step)}
        <li>{t(`welcome.steps.step${step}`)}</li>
      {/each}
    </ol>
    <p>{t('welcome.trayHint')}</p>
  </div>
</div>

<style>
  .welcome { height: 100%; overflow: auto; display: flex; padding: clamp(20px, 5vw, 64px); container-type: inline-size; }
  .content { width: min(100%, 720px); margin: auto; }
  header { display: flex; gap: 16px; align-items: center; }
  h1 { font-size: 28px; letter-spacing: -0.04em; }
  small { font-size: 12px; letter-spacing: 0; font-weight: 500; color: var(--text-secondary); }
  section { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 28px 0; }
  .feature { border-radius: 16px; padding: 18px; background: var(--bg-secondary); }
  .feature :global(svg) { color: var(--accent-color); margin-bottom: 10px; }
  h2 { font-size: 16px; margin-bottom: 6px; }
  p, li { font-size: 14px; line-height: 1.65; color: var(--text-secondary); }
  ol { padding-left: 1.2em; margin: 10px 0 20px; }
  li::marker { color: var(--accent-color); font-weight: 600; }
  @container (max-width: 560px) {
    section { grid-template-columns: 1fr; margin-block: 18px; }
    .feature { display: grid; grid-template-columns: 32px 1fr; padding: 12px; }
    .feature p { grid-column: 2; }
    .feature :global(svg) { grid-row: span 2; }
  }
</style>
