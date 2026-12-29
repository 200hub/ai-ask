<script lang='ts'>
  import { i18n } from '$lib/i18n'
  import { configStore } from '$lib/stores/config.svelte'
  import { desktopNotesStore as notes } from '$lib/stores/desktop-notes.svelte'
  import { knowledge } from '$lib/stores/knowledge.svelte'
  import { Cloud, FolderOpen, X } from '@lucide/svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { onMount } from 'svelte'

  const { close }: { close: () => void } = $props()
  const t = i18n.t
  let dialog: HTMLDialogElement
  let path = $state(knowledge.report?.root ?? '')
  let sync = $state(configStore.config.knowledgeSyncEnabled)
  let pending = $state(false)
  let error = $state(false)
  const enabled = $derived(configStore.config.desktopNotesSyncEnabled)
  const blocked = $derived(knowledge.report?.blocked)
  const windows = navigator.userAgent.includes('Windows')

  async function browse() {
    const selected = await invoke<string | null>('knowledge_pick')
    if (selected)
      path = selected
  }

  async function save() {
    if (pending || blocked || knowledge.busy)
      return
    pending = true
    try {
      // 先关后接入，外部目录导入期间绝不能抢先上传。
      if (!sync)
        await notes.setKnowledgeSync(false)
      if (!await knowledge.refresh(true, path.trim())) {
        error = true
        return
      }
      if (sync && !configStore.config.knowledgeSyncEnabled)
        await notes.setKnowledgeSync(true)
      close()
    }
    catch {
      error = true
    }
    finally {
      pending = false
    }
  }
  onMount(() => dialog.showModal())
</script>

<dialog bind:this={dialog} aria-label={t('knowledge.settings')} oncancel={(event) => {
  event.preventDefault()
  if (!pending)
    close()
}}>
  <form onsubmit={(event) => {
    event.preventDefault()
    void save()
  }}>
    <header><h2>{t('knowledge.settings')}</h2><button type='button' disabled={pending} aria-label={t('common.close')} onclick={close}><X size={18} /></button></header>
    <label for='library-path'>{t('knowledge.path')}</label>
    <div class='row'>
      <input id='library-path' type='text' bind:value={path} placeholder={t('knowledge.local')} disabled={blocked || pending} />
      {#if windows}
        <button type='button' onclick={browse} disabled={blocked || pending}><FolderOpen size={16} />{t('knowledge.choose')}</button>
      {/if}
    </div>
    <p>{t('knowledge.hint')}</p>
    <label class='cloud'><Cloud size={17} />{t('knowledge.sync')}<input data-sync type='checkbox' bind:checked={sync} disabled={blocked || pending} /></label>
    <p>{t('knowledge.syncHint')}</p>
    {#if sync}<p class='explain'>{t(enabled ? 'knowledge.upload' : 'knowledge.off')}</p>{/if}
    {#if error || blocked}<p class='error' role='alert'>{t(blocked ? 'knowledge.blocked' : 'knowledge.error')}</p>{/if}
    <footer>
      {#if knowledge.report?.root}
        <button type='button' disabled={pending} onclick={() => path = ''}>{t('knowledge.detach')}</button>
      {/if}
      <button type='button' disabled={pending} onclick={close}>{t('common.cancel')}</button>
      <button class='primary' data-apply disabled={blocked || pending || knowledge.busy} type='submit'>{t(pending ? 'quickNotes.saving' : 'common.save')}</button>
    </footer>
  </form>
</dialog>

<style>
  dialog { margin:auto; padding:0; color:var(--text-primary); background:var(--bg-primary); width:min(480px,90vw); border:1px solid var(--border-color); border-radius:16px; box-shadow:0 14px 60px #0002; }
  dialog::backdrop { background:#11182752; }
  form { padding:24px; }
  header,footer,.row,.cloud,button { display:flex; align-items:center; gap:8px; }
  header { justify-content:space-between; margin-bottom:22px; }
  h2 { font-size:18px; margin:0; }
  label { font-size:14px; font-weight:600; }
  .row { margin-top:9px; }
  input[type=text] { flex:1; min-width:0; border:1px solid var(--border-color); color:inherit; border-radius:8px; background:var(--bg-secondary); padding:9px; outline-color:var(--accent-color); }
  .cloud { border-top:1px solid var(--border-color); padding-top:18px; margin-top:20px; }
  input[type=checkbox] { width:17px; height:17px; margin-left:auto; accent-color:var(--accent-color); }
  p { font-size:13px; color:var(--text-secondary); line-height:1.7; margin:8px 0 0; }
  .explain { color:var(--accent-color); }
  .error { color:var(--error-color); }
  footer { margin-top:22px; justify-content:flex-end; }
  button { background:var(--bg-secondary); border:0; padding:9px 13px; color:inherit; border-radius:8px; cursor:pointer; font-size:13px; }
  header button { background:none; padding:4px; }
  button.primary { color:var(--text-on-accent); background:var(--accent-color); }
  button:disabled { opacity:.55; }
  button:hover:enabled { filter:brightness(.94); }
</style>
