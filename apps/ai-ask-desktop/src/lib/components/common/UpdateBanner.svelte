<script lang='ts'>
  import { i18n } from '$lib/i18n'
  import { APP_INFO } from '$lib/utils/constants'
  import { desktopUpdate } from '$lib/utils/desktop-update.svelte'
  import { logger } from '$lib/utils/logger'
  import { Modal } from '@h-ai/ui/components/compounds/index'
  import { Button } from '@h-ai/ui/components/primitives/index'
  import { openUrl } from '@tauri-apps/plugin-opener'

  const { compact = true }: { compact?: boolean } = $props()
  const t = i18n.t
  let confirming = $state(false)
  const actionable = $derived(['available', 'downloading', 'ready', 'installing', 'install-failed'].includes(desktopUpdate.status))
  const canInstall = $derived(['ready', 'install-failed'].includes(desktopUpdate.status))

  async function openReleases() {
    try {
      await openUrl(`${APP_INFO.repository}/releases`)
    }
    catch (error) {
      logger.warn('Failed to open desktop releases', { error })
    }
  }

  function confirmInstall() {
    confirming = false
    void desktopUpdate.install()
  }
</script>

{#if !compact || actionable}
  <div class:compact class='desktop-update' role='status' aria-live='polite' data-testid='desktop-update-status' data-status={desktopUpdate.status}>
    {#if desktopUpdate.status === 'unavailable'}
      <p>{t('update.unavailable')}</p>
    {:else if desktopUpdate.status === 'check-failed'}
      <p>{t('update.checkFailed')}</p>
    {:else if desktopUpdate.status === 'current'}
      <p>{t('about.updateLatest')}</p>
    {:else if desktopUpdate.status === 'checking' || desktopUpdate.status === 'idle'}
      <span>{t('about.updateLoading')}</span>
    {:else if desktopUpdate.status === 'downloading'}
      <span>{t('update.banner.statusDownloading')}{desktopUpdate.percent === undefined ? '' : ` ${desktopUpdate.percent}%`}</span>
    {:else if desktopUpdate.status === 'installing'}
      <span>{t('update.installing')}</span>
    {:else}
      <span>{desktopUpdate.latestVersion}</span>
      {#if desktopUpdate.status === 'install-failed'}
        <p>{t('update.installFailed')}</p>
      {/if}
    {/if}
    {#if !compact && desktopUpdate.notes}
      <pre>{desktopUpdate.notes}</pre>
    {/if}
    <div class='actions'>
      {#if desktopUpdate.status === 'available'}
        <Button size='xs' onclick={() => void desktopUpdate.download()}>{t('update.banner.actionDownload')}</Button>
      {:else if canInstall}
        <Button size='xs' onclick={() => { confirming = true }}>{t('update.banner.actionRestart')}</Button>
      {/if}
      {#if !compact}
        {#if desktopUpdate.enabled && !desktopUpdate.busy && !canInstall}
          <Button size='xs' onclick={() => void desktopUpdate.check()}>{t('update.check')}</Button>
        {/if}
        <Button size='xs' onclick={() => void openReleases()}>{t('about.updateSeeChangelog')}</Button>
      {/if}
    </div>
  </div>
{/if}

<Modal
  bind:open={confirming}
  title={t('update.confirmInstall')}
  width='min(100%, 24rem)'
  radius='0.75rem'
  class='update-confirmation'
  bodyClass='update-confirmation-body'
  data-desktop-update-dialog=''
>
  <p class='update-confirmation-message'>{t('update.saveBeforeInstall')}</p>
  {#snippet footer()}
    <div class='update-confirmation-actions'>
      <Button variant='secondary' onclick={() => { confirming = false }}>{t('common.cancel')}</Button>
      <Button variant='primary' data-testid='desktop-update-confirm' onclick={confirmInstall}>{t('common.confirm')}</Button>
    </div>
  {/snippet}
</Modal>

<style>
  .desktop-update { display: flex; flex-direction: column; gap: 0.6rem; color: var(--text-primary);  font-size: 14px; line-height: 1.55; }
  .desktop-update.compact { flex-direction: row; align-items: center; font-size: 0.75rem; -webkit-app-region: no-drag;  max-width: min(45vw, 420px); }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  p { margin: 0; }
  pre { max-height: 12rem; white-space: pre-wrap; overflow: auto; font: inherit; }

  /* 桌面端使用纯 CSS，在更新弹窗内补齐 Hai Modal 的布局和主题。 */
  :global([data-desktop-update-dialog]) {
    --color-base-content: var(--text-primary);
    --color-primary: var(--accent-color);
    -webkit-app-region: no-drag;
  }

  :global([data-desktop-update-dialog] button.hai-modal__backdrop) {
    background: rgb(0 0 0 / 0.42);
  }

  :global(.update-confirmation[role='dialog']) {
    display: flex;
    flex-direction: column;
    background-color: var(--bg-primary);
    border: 1px solid var(--border-color);
    box-shadow: var(--shadow-modal);
    user-select: text;
  }

  :global(.update-confirmation[role='dialog'] .hai-modal__header) {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.875rem 1.25rem 0;
    box-shadow: none;
  }

  :global(.update-confirmation .hai-modal__header h3) {
    min-width: 0;
    font-size: 1.125rem;
    font-weight: 600;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  :global(.update-confirmation .update-confirmation-body) {
    min-height: 0;
    padding: 0.5rem 1.25rem 1.125rem;
    overflow-y: auto;
  }

  .update-confirmation-message {
    color: var(--text-secondary);
    font-size: 0.9375rem;
    line-height: 1.6;
    overflow-wrap: anywhere;
    text-wrap: pretty;
  }

  :global(.update-confirmation[role='dialog'] .hai-modal__footer) {
    flex: none;
    padding: 0.75rem 1.25rem;
    border-top: 1px solid var(--border-color);
    box-shadow: none;
  }

  .update-confirmation-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  .update-confirmation-actions :global(.btn) {
    min-width: 4.5rem;
    min-height: 2.25rem;
    font-family: inherit;
  }

  .update-confirmation-actions :global(.btn-primary) {
    background-color: color-mix(in srgb, var(--accent-hover) 82%, black);
    color: var(--text-on-accent);
  }

  .update-confirmation-actions :global(.btn-primary:hover) {
    background-color: color-mix(in srgb, var(--accent-hover) 74%, black);
  }

  :global(.update-confirmation[role='dialog'] .hai-modal__close:focus-visible),
  .update-confirmation-actions :global(.btn:focus-visible) {
    outline: 2px solid var(--accent-color);
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    :global(.update-confirmation[role='dialog']) {
      animation: none;
    }
  }
  .desktop-update :global(.btn) {
    min-height: 32px; border: 1px solid var(--border-color); border-radius: var(--radius-field);
    background: var(--bg-primary); color: var(--text-primary); padding: 6px 12px; font: inherit; cursor: pointer;
  }
  .compact :global(.btn) { min-height: 28px; padding: 3px 8px; }
  .desktop-update :global(.btn:hover) { color: var(--accent-color); background: var(--accent-soft); }
</style>
