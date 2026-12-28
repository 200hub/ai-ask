<script lang='ts'>
  import type { AIPlatform } from '$lib/types/platform'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { platformsStore } from '$lib/stores/platforms.svelte'
  import { ArrowUpRight, Keyboard, Languages, NotebookPen, SlidersHorizontal } from '@lucide/svelte'
  import { invoke } from '@tauri-apps/api/core'

  const t = i18n.t
  const tools = [
    { title: 'quickNotes.title', icon: NotebookPen, shortcut: 'quickNotesHotkey', run: () => invoke('toggle_quick_notes').catch(() => appState.setError(t('desktopNotes.openError'))) },
    { title: 'sidebar.translation', icon: Languages, shortcut: 'translationHotkey', run: () => appState.switchToTranslationView() },
  ] as const

  function openPlatform(platform: AIPlatform) {
    appState.switchToChatView(platform)
    void configStore.setLastUsedPlatform(platform.id)
  }

  function shortcut(value: string) {
    return value.replace('CommandOrControl', /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl').replace('Control', 'Ctrl').replaceAll('+', ' + ')
  }
</script>

<div class='welcome'>
  <div class='workspace'>
    <div class='heading'>
      <h1>{t('welcome.start')}</h1>
      <button class='manage' type='button' onclick={() => appState.openSettings()}>
        <SlidersHorizontal size={16} />{t('welcome.manage')}
      </button>
    </div>
    <div class='providers'>
      {#each platformsStore.enabledPlatforms as platform (platform.id)}
        <button type='button' aria-label={i18n.format('welcome.open', { name: platform.name })} onclick={() => openPlatform(platform)}>
          <span class='mark'><img src={platform.icon} alt='' /></span>
          <span class='name'>{platform.name}</span>
          <ArrowUpRight class='arrow' size={16} />
        </button>
      {:else}
        <p>{t('chat.selectPlatform')}</p>
      {/each}
    </div>
    <h2>{t('welcome.tools')}</h2>
    <div class='tools'>
      {#each tools as tool (tool.shortcut)}
        <button type='button' onclick={tool.run} aria-label={i18n.format('welcome.open', { name: t(tool.title) })}>
          <tool.icon size={20} />{t(tool.title)}
          {#if configStore.config[tool.shortcut]}
            <kbd>{shortcut(configStore.config[tool.shortcut])}</kbd>
          {/if}
        </button>
      {/each}
    </div>
    <footer>
      <Keyboard size={16} />
      <p>{i18n.format('welcome.features.hotkeyDescription', { shortcut: shortcut(configStore.config.globalHotkey) })}</p>
      <span>{t('welcome.trayHint')}</span>
    </footer>
  </div>
</div>

<style>
  .welcome { height: 100%; display: flex; overflow: auto; container-type: inline-size; background: var(--bg-secondary); padding: clamp(20px, 5vw, 64px); }
  .workspace { width: min(100%, 864px); margin: auto; }
  .heading, button, footer, .mark { display: flex; align-items: center; }
  .heading { justify-content: space-between; gap: 16px; margin-bottom: 22px; }
  h1 { font-size: clamp(21px, 4cqw, 29px); font-weight: 680; letter-spacing: -.035em; }
  h2 { margin: 34px 0 14px; font-size: var(--hai-font-size-md); font-weight: 650; }
  .providers, .tools { display: grid; gap: 12px; grid-template-columns: repeat(3, minmax(0,1fr)); }
  .tools { grid-template-columns: repeat(2, minmax(0,1fr)); }
  button { gap: 12px; text-align: left; cursor: pointer; border: 0; border-radius: var(--radius-box);
    padding: 14px 16px; background: var(--bg-primary); color: var(--text-primary); font-size: 15px; font-weight: 600; }
  button:hover { background: var(--accent-soft); color: var(--accent-color); }
  button:active { background: var(--accent-soft); }
  .manage { flex-shrink: 0; padding: 8px 10px; gap: 7px; color: var(--text-secondary); font-size: 13px; font-weight: 550; }
  .mark { flex-shrink: 0; width: 34px; height: 34px; justify-content: center; border-radius: 10px; background: white; }
  img { width: 26px; height: 26px; object-fit: contain; border-radius: 6px; }
  .name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .providers :global(.arrow) { flex: none; color: var(--text-tertiary); margin-inline-start: auto; }
  .providers button:hover :global(.arrow), .tools :global(svg), .manage:hover { color: var(--accent-color); }
  .tools button { min-height: 64px; flex-wrap: wrap; }
  .tools button:first-child { background: var(--accent-soft); color: var(--accent-color); }
  .tools button:first-child:hover { box-shadow: inset 3px 0 var(--accent-color); }
  kbd { margin-left: auto; font: 500 12px var(--ui-font); color: var(--text-secondary); padding: 4px 8px; background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 6px; }
  footer { margin-top: 26px; flex-wrap: wrap; gap: 6px; color: var(--text-secondary); font-size: 12px; line-height: 1.65; }
  footer span { color: var(--text-tertiary); }
  @container (max-width: 660px) {
    .providers { grid-template-columns: repeat(2, minmax(0,1fr)); }
    button { padding: 10px; gap: 8px; font-size: 14px; }
    .tools { grid-template-columns: 1fr; }
    .tools button { min-height: 46px; }
    footer span { flex-basis: 100%; }
  }
  @container (max-width: 340px) {
    .providers { grid-template-columns: 1fr; }
    .heading { flex-wrap: wrap; }
  }
</style>
