<script lang='ts'>
  import { i18n } from '$lib/i18n'
  import { Empty } from '@h-ai/ui/components/compounds/index'
  import { CloudOff, PanelsTopLeft, RotateCw } from '@lucide/svelte'
  import LoadingSpinner from './LoadingSpinner.svelte'

  const { loading = false, message, title = '', reload, retryLabel }: {
    loading?: boolean
    message: string
    title?: string
    reload?: () => void
    retryLabel?: string
  } = $props()
</script>

<div class='status' class:loading-overlay={loading} class:error-overlay={reload} role={reload ? 'alert' : 'status'}>
  {#if loading}
    <LoadingSpinner size='large' {message} />
  {:else}
    <Empty title={title || message} description={title ? message : ''} class='page-empty'>
      {#if reload}<CloudOff size={30} />{:else}<PanelsTopLeft size={30} />{/if}
    </Empty>
    {#if reload}
      <button type='button' class='btn btn-primary reload-btn' onclick={reload}>
        <RotateCw size={15} />{retryLabel ?? i18n.t('common.retry')}
      </button>
    {/if}
  {/if}
</div>

<style>
  :global(.platform-page) { height: 100%; overflow: auto; display: grid; place-items: center; }
  .status { max-width: 420px; padding: 24px; text-align: center; color: var(--text-secondary); }
  .status :global(.page-empty) { display: grid; justify-items: center; gap: 12px; font-size: 14px; line-height: 1.6; }
  .status :global(h3) { font-size: var(--hai-font-size-md); font-weight: 580; color: var(--text-primary); }
  .status :global(svg) { color: var(--accent-color); }
  .reload-btn { margin-top: 18px; min-height: 38px; gap: 8px; }
  .reload-btn :global(svg) { color: inherit; }
</style>
