<script lang='ts'>
  import type { AIPlatform } from '$lib/types/platform'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { platformsStore } from '$lib/stores/platforms.svelte'
  import { BookOpen, Languages, MessagesSquare, NotebookPen, Settings } from '@lucide/svelte'
  /**
   * 侧边栏组件 - 显示AI平台图标和功能入口
   */
  import { invoke } from '@tauri-apps/api/core'

  const t = i18n.t

  /**
   * 选择AI平台
   */
  function selectPlatform(platform: AIPlatform) {
    const alreadySelected
      = appState.currentView === 'chat' && appState.selectedPlatform?.id === platform.id

    if (alreadySelected) {
      appState.switchToWelcomeView()
      configStore.setLastUsedPlatform(null)
      return
    }

    appState.switchToChatView(platform)
    configStore.setLastUsedPlatform(platform.id)
  }
</script>

<aside class='sidebar'>
  <nav class='core-tools' aria-label={t('welcome.tools')}>
    {#if configStore.config.gatewayEnabled}
      <button
        class='platform-item'
        data-gateway
        aria-pressed={appState.currentView === 'gateway'}
        title={t('gateway.title')}
        aria-label={t('gateway.title')}
        onclick={() => appState.currentView = 'gateway'}
      >
        <MessagesSquare size={22} />
      </button>
    {/if}
    <button
      class='platform-item'
      data-knowledge
      aria-pressed={appState.currentView === 'knowledge'}
      title={t('knowledge.title')}
      aria-label={t('knowledge.title')}
      onclick={() => appState.currentView = 'knowledge'}
    >
      <BookOpen size={22} />
    </button>
  </nav>
  <nav class='platform-list' aria-label={t('sidebar.platforms')}>
    {#each platformsStore.enabledPlatforms as platform (platform.id)}
      <button
        class='platform-item'
        aria-pressed={appState.currentView === 'chat' && appState.selectedPlatform?.id === platform.id}
        onclick={() => selectPlatform(platform)}
        title={platform.name}
        aria-label={platform.name}
      >
        <img
          src={platform.icon}
          alt={platform.name}
          class='platform-icon'
          onerror={(e) => {
            const target = e.currentTarget as HTMLImageElement
            target.src
              = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2240%22 height=%2240%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22currentColor%22 stroke-width=%222%22 stroke-linecap=%22round%22 stroke-linejoin=%22round%22%3E%3Ccircle cx=%2212%22 cy=%2212%22 r=%2210%22/%3E%3C/svg%3E'
          }}
        />
      </button>
    {/each}
  </nav>

  <div class='bottom-actions'>
    <button
      class='action-btn'
      onclick={() => invoke('toggle_quick_notes').catch(() => appState.setError(t('desktopNotes.openError')))}
      title={t('quickNotes.title')}
      aria-label={t('quickNotes.title')}
    >
      <NotebookPen size={20} />
    </button>
    <button
      class='action-btn'
      aria-pressed={appState.currentView === 'translation'}
      onclick={() => appState.switchToTranslationView()}
      title={t('sidebar.translation')}
      aria-label={t('sidebar.translation')}
    >
      <Languages size={20} />
    </button>

    <button
      class='action-btn'
      aria-pressed={appState.currentView === 'settings'}
      onclick={() => appState.openSettings()}
      title={t('sidebar.settings')}
      aria-label={t('sidebar.settings')}
    >
      <Settings size={20} />
    </button>
  </div>
</aside>

<style>
  .sidebar, .core-tools, .platform-list, .bottom-actions {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  .sidebar {
    flex: 0 0 64px;
    min-height: 0;
    gap: 0;
    justify-content: space-between;
    background: var(--bg-primary);
    border-right: 1px solid var(--border-color);
    user-select: none;
  }
  .core-tools, .platform-list, .bottom-actions { width: 100%; padding-block: 10px; gap: 3px; }
  .core-tools { border-bottom: 1px solid var(--border-color); flex: none; }
  .platform-list { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain; }
  .bottom-actions { border-top: 1px solid var(--border-color); flex-shrink: 0; }
  button {
    display: grid;
    place-items: center;
    position: relative;
    flex: 0 0 40px;
    width: 40px;
    border: 0;
    border-radius: 12px;
    color: var(--text-secondary);
    background: transparent;
    cursor: pointer;
  }
  .platform-icon { width: 30px; height: 30px; padding: 3px; object-fit: contain; border-radius: 9px; background: white; }
  .action-btn:first-child { color: var(--accent-color); background: var(--accent-soft); margin-bottom: 4px; }
  .action-btn:first-child:hover { background: color-mix(in srgb, var(--accent-color) 20%, transparent); }
  @media (max-height: 560px) {
    .sidebar { flex-basis: 54px; }
    .core-tools, .platform-list, .bottom-actions { padding-block: 6px; gap: 2px; }
    button { flex-basis: 36px; width: 36px; }
  }
  button:hover { background: var(--bg-tertiary); }
  button[aria-pressed='true'] { color: var(--accent-color); background: var(--accent-soft); }
  button[aria-pressed='true']::before {
    content: '';
    position: absolute;
    left: -5px;
    width: 3px;
    height: 21px;
    border-radius: 3px;
    background: currentColor;
  }
</style>
