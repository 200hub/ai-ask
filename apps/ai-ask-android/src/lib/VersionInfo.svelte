<script lang='ts'>
  import { Browser } from '@capacitor/browser'
  import { Download, ExternalLink, Info, RefreshCw } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { logger } from 'ai-ask-shared/logger'
  import { onMount, tick } from 'svelte'
  import { checkForUpdate, installedVersion, latestReleaseUrl } from './updates'

  const t = i18n.t
  let card: HTMLElement
  let installed = $state<Awaited<ReturnType<typeof installedVersion>>>()
  let update = $state<Awaited<ReturnType<typeof checkForUpdate>>>()
  let busy = $state<'read' | 'check' | 'open' | null>(null)
  let checkError = $state('')
  let openFailed = $state(false)
  const error = $derived(openFailed ? 'android.update.openFailed' : checkError)

  async function check() {
    if (busy)
      return
    checkError = ''
    openFailed = false
    update = undefined
    try {
      // 初次打开设置只读本机版本。用户主动检查时才访问发布服务。
      if (!installed) {
        busy = 'read'
        installed = await installedVersion()
        return
      }
      busy = 'check'
      update = await checkForUpdate(installed.version)
    }
    catch (cause) {
      checkError = installed ? 'update.checkFailed' : 'android.update.readFailed'
      logger.warn('Android version check failed', { stage: busy, causeName: cause instanceof Error ? cause.name : undefined })
    }
    finally {
      busy = null
      await tick()
      if (card?.isConnected && (update !== undefined || error) && (document.activeElement === document.body || card.contains(document.activeElement)))
        card.scrollIntoView({ block: 'nearest' })
    }
  }

  async function openInBrowser() {
    if (busy)
      return
    busy = 'open'
    openFailed = false
    try {
      await Browser.open({ url: update?.url ?? latestReleaseUrl })
    }
    catch {
      openFailed = true
      logger.warn('Failed to open Android release in browser')
    }
    finally { busy = null }
  }

  onMount(() => {
    void check()
  })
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
      <RefreshCw size={16} />{t(busy === 'check' ? 'about.updateLoading' : checkError ? 'android.retry' : 'update.check')}
    </button>
  </div>
  {#if error}
    <p class='field-help error' role='alert'>{t(error)}</p>
  {/if}
  {#if update}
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
  {:else if update === null}
    <p class='field-help' role='status'>{t('about.updateLatest')}</p>
  {/if}
</section>

<style>
  .version-info { overflow-wrap: anywhere; }
  .version-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
  .version-row .field-help, strong + .field-help { margin-top: 4px; }
  .error { color: var(--error); }
</style>
