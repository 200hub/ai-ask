<script lang='ts'>
  import type { SettingsTab } from '$lib/types/config'
  import { i18n } from '$lib/i18n'
  import { SplitPane } from '@h-ai/ui/components/compounds/index'
  import { Cloud, Globe, Info, Languages, Layers3, NotebookPen, PanelLeftClose, PanelLeftOpen, SlidersHorizontal } from '@lucide/svelte'
  import AboutSettings from './AboutSettings.svelte'
  import DesktopNotesSettings from './DesktopNotesSettings.svelte'
  import GeneralSettings from './GeneralSettings.svelte'
  import PlatformSettings from './PlatformSettings.svelte'
  import ProxySettings from './ProxySettings.svelte'
  import SyncSettings from './SyncSettings.svelte'
  import TranslationSettings from './TranslationSettings.svelte'
  import './settings.css'

  const t = i18n.t
  const tabs = [
    { id: 'general', label: 'settings.general', icon: SlidersHorizontal, page: GeneralSettings },
    { id: 'platforms', label: 'settings.platforms', icon: Layers3, page: PlatformSettings },
    { id: 'proxy', label: 'settings.proxy', icon: Globe, page: ProxySettings },
    { id: 'translation', label: 'settings.translation', icon: Languages, page: TranslationSettings },
    { id: 'desktop-notes', label: 'settings.desktopNotes', icon: NotebookPen, page: DesktopNotesSettings },
    { id: 'sync', label: 'settings.sync', icon: Cloud, page: SyncSettings },
    { id: 'about', label: 'settings.about', icon: Info, page: AboutSettings },
  ] as const

  let currentTab = $state<SettingsTab>('general')
  let folded = $state(false)
  let navigationWidth = $state(204)
  let expandedWidth = 204
  const toggleLabel = $derived(t(folded ? 'settings.expandNav' : 'settings.collapseNav'))
  const active = $derived(tabs.find(tab => tab.id === currentTab) ?? tabs[0])

  function toggleNavigation() {
    if (!folded)
      expandedWidth = navigationWidth
    folded = !folded
    navigationWidth = folded ? 56 : expandedWidth
  }
</script>

<div class='settings-page'>
  <SplitPane class='settings-layout' bind:width={navigationWidth} handlePosition='hidden'
    resizable={!folded} minFirst={folded ? 56 : 160} minSecond={372} breakpoint={680}>
    {#snippet first()}
      <aside class='settings-sidebar' class:folded>
        <header>
          <span>{t('settings.categories')}</span>
          <button type='button' aria-label={toggleLabel} title={toggleLabel} aria-expanded={!folded} onclick={toggleNavigation}>
            {#if folded}<PanelLeftOpen size={17} />{:else}<PanelLeftClose size={17} />{/if}
          </button>
        </header>
        <nav aria-label={t('settings.title')}>
          {#each tabs as tab (tab.id)}
            <button
              type='button'
              class='sidebar-tab'
              title={folded ? t(tab.label) : undefined}
              aria-label={t(tab.label)}
              aria-current={currentTab === tab.id ? 'page' : undefined}
              onclick={(event) => {
                currentTab = tab.id
                event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
              }}
            >
              <tab.icon size={18} aria-hidden='true' />
              <span>{t(tab.label)}</span>
            </button>
          {/each}
        </nav>
      </aside>
    {/snippet}
    {#key currentTab}
      <section class='settings-main' aria-label={t(active.label)}>
        <active.page />
      </section>
    {/key}
  </SplitPane>
</div>

<style>
  .settings-page { height: 100%; background: var(--bg-primary); container-type: inline-size; }
  .settings-page :global(.settings-layout) { height: 100%; }
  .settings-page :global(.settings-layout > [data-handle-position] > [role='separator']) {
    background: linear-gradient(to right, var(--bg-primary) 50%, var(--bg-secondary) 50%);
  }
  .settings-sidebar { padding: 14px 10px 20px 14px; min-width: 0; overflow: auto; }
  header { display: flex; justify-content: space-between; align-items: center; margin: 0 0 10px 12px; color: var(--text-tertiary); font-size: 12px; font-weight: 600; }
  header button { display: grid; place-items: center; background: transparent; color: var(--text-secondary); border: 0; width: 32px; height: 32px; cursor: pointer; border-radius: var(--radius-field); }
  header button:hover { color: var(--accent-color); background: var(--accent-soft); }
  @container (min-width: 680px) {
    .settings-sidebar.folded { padding-inline: 10px 4px; }
    .folded span { display: none; }
    .folded header { margin-left: 0; justify-content: center; }
    .folded .sidebar-tab { justify-content: center; padding-inline: 0; }
  }
  nav { display: flex; flex-direction: column; gap: 4px; }
  .sidebar-tab {
    display: flex; align-items: center; gap: 12px; min-height: 42px; padding: 10px 13px;
    border: 0; border-radius: var(--radius-field); text-align: start; cursor: pointer;
    background: transparent; font-size: var(--hai-font-size-sm); color: var(--text-secondary);
  }
  .sidebar-tab :global(svg) { flex: none; }
  .sidebar-tab:hover { background: var(--bg-tertiary); }
  .sidebar-tab[aria-current] { background: var(--accent-soft); color: var(--accent-color); font-weight: 650; }
  .settings-main {
    flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: clamp(16px, 3.2vw, 44px);
    container-type: inline-size; background: var(--bg-secondary); scroll-padding: 16px;
  }
  .settings-main > :global(*) { max-width: 920px; margin-inline: auto; }
  @container (max-width: 679px) {
    header { display: none; }
    .settings-sidebar { width: 100%; padding: 6px 8px; }
    nav { flex-direction: row; overflow-x: auto; padding: 3px; }
    .sidebar-tab { flex-shrink: 0; padding: 8px 10px; min-height: 36px; gap: 6px; }
  }
</style>
