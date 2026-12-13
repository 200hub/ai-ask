<script lang='ts'>
  import type { SettingsTab } from '$lib/types/config'
  import { i18n } from '$lib/i18n'
  import { Globe, Info, Languages, Layers3, NotebookPen, SlidersHorizontal } from '@lucide/svelte'
  import AboutSettings from './AboutSettings.svelte'
  import DesktopNotesSettings from './DesktopNotesSettings.svelte'
  import GeneralSettings from './GeneralSettings.svelte'
  import PlatformSettings from './PlatformSettings.svelte'
  import ProxySettings from './ProxySettings.svelte'
  import TranslationSettings from './TranslationSettings.svelte'
  import './settings.css'

  const t = i18n.t
  const tabs = [
    { id: 'general', label: 'settings.general', icon: SlidersHorizontal, page: GeneralSettings },
    { id: 'platforms', label: 'settings.platforms', icon: Layers3, page: PlatformSettings },
    { id: 'proxy', label: 'settings.proxy', icon: Globe, page: ProxySettings },
    { id: 'translation', label: 'settings.translation', icon: Languages, page: TranslationSettings },
    { id: 'desktop-notes', label: 'settings.desktopNotes', icon: NotebookPen, page: DesktopNotesSettings },
    { id: 'about', label: 'settings.about', icon: Info, page: AboutSettings },
  ] as const

  let currentTab = $state<SettingsTab>('general')
  const active = $derived(tabs.find(tab => tab.id === currentTab) ?? tabs[0])
</script>

<div class='settings-page'>
  <aside class='settings-sidebar'>
    <nav aria-label={t('settings.title')}>
      {#each tabs as tab (tab.id)}
        <button
          type='button'
          class='sidebar-tab'
          aria-current={currentTab === tab.id ? 'page' : undefined}
          onclick={(event) => {
            currentTab = tab.id
            event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          }}
        >
          <tab.icon size={18} aria-hidden='true' />
          {t(tab.label)}
        </button>
      {/each}
    </nav>
  </aside>
  {#key currentTab}
    <section class='settings-main' aria-label={t(active.label)}>
      <active.page />
    </section>
  {/key}
</div>

<style>
  .settings-page {
    height: 100%;
    display: flex;
  }
  .settings-sidebar {
    width: clamp(172px, 20%, 232px);
    flex-shrink: 0;
    padding: 24px 12px;
    overflow: auto;
    border-right: 1px solid var(--border-color);
  }
  nav { display: flex; flex-direction: column; gap: 4px; }
  .sidebar-tab {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 11px 13px;
    font: inherit;
    font-size: 14px;
    text-align: left;
    cursor: pointer;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--text-secondary);
  }
  .sidebar-tab:hover { background: var(--bg-secondary); }
  .sidebar-tab[aria-current] { background: var(--accent-soft); color: var(--accent-color); font-weight: 650; }
  .settings-main {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    padding: clamp(16px, 3.5vw, 40px);
    container-type: inline-size;
    background: var(--bg-secondary);
  }
  .settings-main > :global(*) { max-width: 860px; margin-inline: auto; }
  @media (max-width: 800px) {
    .settings-page { flex-direction: column; }
    .settings-sidebar { width: 100%; padding: 8px; border: 0; }
    nav { flex-direction: row; overflow-x: auto; padding: 3px; }
    .sidebar-tab { flex-shrink: 0; padding: 9px 12px; gap: 6px; }
  }
</style>
