<script lang='ts'>
  import PlatformStatus from '$lib/components/common/PlatformStatus.svelte'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { connectPlatformPage } from '$lib/utils/platform-page.svelte'

  const t = i18n.t
  let failed = $state(false)
  const reload = connectPlatformPage('chat', () => appState.selectedPlatform, (status) => {
    failed = status === 'failed'
    appState.setWebviewLoading(status === 'loading')
  })
</script>

<div class='chat-container platform-page'>
  {#if !appState.selectedPlatform}
    <PlatformStatus message={t('chat.selectPlatform')} />
  {:else if appState.webviewLoading}
    <PlatformStatus loading message={t('chat.loading')} />
  {:else if failed}
    <PlatformStatus message={t('chat.loadErrorMessage')} {reload} retryLabel={t('chat.reload')} />
  {/if}
</div>
