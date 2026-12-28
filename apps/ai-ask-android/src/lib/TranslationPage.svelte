<script lang='ts'>
  import { ExternalLink, Languages, RefreshCw } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { translationPreferences } from './translation.svelte'
  import TranslatorSelect from './TranslatorSelect.svelte'
  import WebsiteViewport from './WebsiteViewport.svelte'

  const t = i18n.t
  // 本次访问可临时切换，离开页面后释放选择和网页。
  let temporary = $state<string>()
  let site = $state<WebsiteViewport>()
  const active = $derived(translationPreferences.platform(temporary))

  /** 网页没有历史时交由主界面返回便签。 @example await translation.back() */
  export async function back(): Promise<boolean> {
    return await site?.back() ?? false
  }
</script>

<section class='website-view' aria-label={t('translation.title')}>
  {#if translationPreferences.ready}
    <div class='website-bar'>
      <div class='translator'>
        <Languages size={20} />
        <TranslatorSelect value={active.id} label={t('translation.selectPlatform')} onselect={(id) => { temporary = id }} />
      </div>
      <button type='button' class='plain-icon' aria-label={t('translation.reload')} onclick={() => site?.reload()}><RefreshCw size={19} /></button>
      <button type='button' class='plain-icon' aria-label={t('android.models.browser')} onclick={() => site?.open()}><ExternalLink size={19} /></button>
    </div>
    <WebsiteViewport address={active.url} name={t(`android.translation.${active.id}`, active.name)} bind:this={site} />
  {:else if translationPreferences.error}
    <p class='notice error' role='alert'>{t(translationPreferences.error)}</p>
    <button type='button' class='secondary' onclick={() => translationPreferences.load()}>{t('android.retry')}</button>
  {:else}
    <p class='notice' role='status'>{t('translation.loading')}</p>
  {/if}
</section>

<style>
  .translator { flex: 1; display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--accent); padding: 0 12px; border-radius: 10px; background: var(--accent-soft); }
  .translator :global(select) { flex: 1; min-width: 0; min-height: var(--hai-touch-target-min); border: none; color: var(--ink); background: transparent; font-weight: 650; }
</style>
