<script lang='ts'>
  import { Browser } from '@capacitor/browser'
  import { Download, ExternalLink, Info, RefreshCw } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { logger } from 'ai-ask-shared/logger'
  import { tick } from 'svelte'
  import { androidUpdate as updater } from './android-update.svelte'
  import UpdatePrompt from './UpdatePrompt.svelte'
  import { latestReleaseUrl } from './updates'

  const t = i18n.t
  let card: HTMLElement
  const installed = $derived(updater.installed)
  const update = $derived(updater.browserUpdate)
  let opening = $state(false)
  const busy = $derived(opening || updater.checking || updater.installing || !!updater.pending)
  let openFailed = $state(false)
  const error = $derived(openFailed ? 'android.update.openFailed' : updater.error)

  async function check() {
    if (busy)
      return
    openFailed = false
    await updater.refresh(true)
    await tick()
    if (card?.isConnected && (document.activeElement === document.body || card.contains(document.activeElement)))
      card.scrollIntoView({ block: 'nearest' })
  }

  async function openInBrowser() {
    if (busy)
      return
    opening = true
    openFailed = false
    try {
      await Browser.open({ url: update?.url ?? latestReleaseUrl })
    }
    catch {
      openFailed = true
      logger.warn('Failed to open Android release in browser')
    }
    finally { opening = false }
  }
</script>

<section class='card form version-info' aria-labelledby='version-title' bind:this={card}>
  <div class='version-row'>
    <div>
      <h2 id='version-title' class='form-title'><Info size={18} />{t('android.update.title')}</h2>
      {#if installed}
        <p class='field-help'>{installed.build ? i18n.format('android.update.installed', installed) : installed.version}</p>
      {/if}
    </div>
    <button type='button' class='secondary' onclick={check} disabled={!!busy}>
      <RefreshCw size={16} />{t(updater.checking ? 'about.updateLoading' : updater.error ? 'android.retry' : 'update.check')}
    </button>
  </div>
  {#if error && error !== 'android.update.installFailed'}
    <p class='field-help error' role='alert'>{t(error)}</p>
  {/if}
  {#if updater.pending}
    <p class='field-help' role='status'>{i18n.format('android.update.downloading', { version: updater.pending })}</p>
  {:else if updater.ready && !updater.prompt}
    <UpdatePrompt inline />
  {:else if update}
    <div role='status'>
      <strong>{i18n.format('about.updateAvailable', { version: update.version })}</strong>
      <p class='field-help'>{t('android.update.downloadHint')}</p>
    </div>
    <button type='button' class='primary' disabled={!!busy} onclick={openInBrowser}>
      <Download size={18} />{t('update.banner.actionDownload')}
    </button>
  {:else if error}
    <button type='button' class='text-button' disabled={!!busy} onclick={openInBrowser}>
      <ExternalLink size={16} />{t('android.update.releases')}
    </button>
  {:else if updater.current}
    <p class='field-help' role='status'>{t('about.updateLatest')}</p>
  {/if}
</section>

<style>
  .version-info { overflow-wrap: anywhere; }
  .version-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
  .version-row .field-help, strong + .field-help { margin-top: 4px; }
  .error { color: var(--error); }
</style>
