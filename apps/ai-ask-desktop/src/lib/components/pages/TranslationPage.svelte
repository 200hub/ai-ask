<script lang='ts'>
  import PlatformStatus from '$lib/components/common/PlatformStatus.svelte'
  import { i18n } from '$lib/i18n'
  import { translationStore } from '$lib/stores/translation.svelte'
  import { connectPlatformPage } from '$lib/utils/platform-page.svelte'

  const t = i18n.t
  let isLoading = $state(false)
  let loadError = $state<string | null>(null)

  $effect(() => {
    if (!translationStore.currentPlatform?.enabled) {
      const fallback = translationStore.enabledPlatforms[0]
      if (fallback)
        translationStore.setCurrentPlatform(fallback.id)
    }
  })

  const reload = connectPlatformPage('translation', () => translationStore.currentPlatform, (status) => {
    isLoading = status === 'loading'
    loadError = status === 'failed' ? translationStore.currentPlatform?.name ?? null : null
  })
</script>

<div class='translation-container platform-page'>
  {#if !translationStore.currentPlatform}
    <PlatformStatus title={t('translation.noPlatforms')} message={t('translation.emptyHint')} />
  {:else if isLoading}
    <PlatformStatus loading message={t('translation.loading')} />
  {:else if loadError}
    <PlatformStatus title={t('translation.loadErrorTitle')} message={i18n.format('translation.loadErrorMessage', { name: loadError })}
      {reload} retryLabel={t('translation.reload')} />
  {:else}
    <PlatformStatus message={i18n.format('translation.externalWindowHint', { name: translationStore.currentPlatform.name })} />
  {/if}
</div>
