<script lang='ts'>
  import { CircleCheck } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { androidUpdate as update } from './android-update.svelte'

  const { inline = false }: { inline?: boolean } = $props()
  const t = i18n.t
</script>

<div class='update-prompt' class:inline>
  <div class='message' role='status'>
    <strong><CircleCheck size={17} />{i18n.format('android.update.ready', { version: update.ready })}</strong>
    {#if update.permission}
      <p>{t('android.update.permission')}</p>
    {:else if update.error === 'android.update.installFailed'}
      <p role='alert'>{t(update.error)}</p>
    {/if}
  </div>
  <div class='actions'>
    {#if !inline}
      <button type='button' class='text-button' onclick={() => update.dismiss()}>{t('android.update.later')}</button>
    {/if}
    <button type='button' class='primary' disabled={update.installing || update.checking} onclick={() => update.install()}>
      {t('android.update.install')}
    </button>
  </div>
</div>

<style>
  .update-prompt {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 12px;
    background: var(--accent-soft);
    padding: 8px max(18px, calc((100% - 700px) / 2));
    font-size: 14px;
    line-height: 1.45;
  }
  .inline { border-radius: var(--radius-field); padding: 14px; }
  .actions { flex-wrap: wrap; max-width: 100%; }
  @media (max-width: 380px) { .actions { width: 100%; justify-content: flex-end; } }
  .message { flex: 1 1 160px; overflow-wrap: anywhere; }
  strong { display: flex; gap: 6px; align-items: center; }
  strong :global(svg) { flex-shrink: 0; color: var(--accent); }
  p { margin-top: 4px; }
  [role='alert'] { color: var(--error); }
  .actions { margin-left: auto; display: flex; align-items: center; gap: 8px; }
</style>
