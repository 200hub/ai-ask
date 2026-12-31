<script lang='ts'>
  import { i18n } from '$lib/i18n'
  import { Confirm } from '@h-ai/ui/components/compounds/index'

  const { message, confirm, close }: {
    message: string
    confirm: () => Promise<void>
    close: () => void
  } = $props()
  const t = i18n.t
  let loading = $state(false)
  let failed = $state(false)

  async function submit() {
    if (loading)
      return false
    loading = true
    try {
      await confirm()
      close()
      return true
    }
    catch {
      failed = true
      return false
    }
    finally {
      loading = false
    }
  }
</script>

<Confirm open class='ask-delete' variant='error' title={t('common.delete')}
  message={failed ? `${message}\n${t('errors.saveFailed')}` : message}
  confirmText={t('common.delete')} cancelText={t('common.cancel')}
  {loading} onconfirm={submit} oncancel={close} />

<style>
  :global(dialog.ask-delete) { margin:auto; border:1px solid var(--border-color); border-radius:16px; width:min(400px,calc(100vw - 32px)); padding:0; background:var(--bg-primary); color:var(--text-primary); box-shadow:0 14px 44px #0002; }
  :global(dialog.ask-delete::backdrop) { background:#10182855; }
  :global(.ask-delete .modal-box) { padding:22px 24px; }
  :global(.ask-delete h3) { font-size:17px; margin:0; }
  :global(.ask-delete p) { font-size:14px; line-height:1.65; color:var(--text-secondary); margin:12px 0 22px; overflow-wrap:anywhere; white-space:pre-line; }
  :global(.ask-delete .modal-action) { display:flex; justify-content:flex-end; gap:10px; }
  :global(.ask-delete .modal-action button) { background:var(--bg-secondary); font:inherit; font-size:14px; border-radius:8px; border:1px solid var(--border-color); color:var(--text-primary); padding:8px 18px; cursor:pointer; }
  :global(.ask-delete .modal-action button:last-child) { background:var(--error-color); color:white; border-color:transparent; }
  :global(.ask-delete button:hover) { filter:brightness(.94); }
  :global(.ask-delete button:focus-visible) { outline:2px solid var(--accent-color); outline-offset:2px; }
</style>
