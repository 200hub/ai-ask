<script lang='ts'>
  import type { ThemeMode } from './appearance'
  import { THEMES } from '@h-ai/ui/theme'
  import { Check, ChevronDown, Monitor, X } from '@lucide/svelte'
  import { i18n } from './i18n.svelte'

  const { value, disabled, onselect }: {
    value: ThemeMode
    disabled: boolean
    onselect: (theme: ThemeMode) => void
  } = $props()
  const t = i18n.t
  const active = $derived(THEMES.find(theme => theme.id === value))
  let dialog: HTMLDialogElement
  let pending = $state(false)

  async function choose(id: string) {
    if (pending)
      return
    pending = true
    try {
      if (id !== value)
        await onselect(id)
      dialog.close()
    }
    finally {
      pending = false
    }
  }
</script>

<div class='theme-options'>
  <button class='trigger' data-themes type='button' aria-haspopup='dialog' {disabled} onclick={() => dialog.showModal()}>
    {#if active}
      <span class='palette' style:background={active.bgColor} style:color={active.primaryColor}></span>
      {t(`general.palettes.${active.id}`)}
    {:else}
      <Monitor size={16} />{t('general.themeSystem')}
    {/if}
    <ChevronDown size={16} />
  </button>
  <dialog bind:this={dialog} aria-label={t('general.theme')}>
    <header>
      <strong>{t('general.theme')}</strong>
      <button class='dismiss' type='button' aria-label={t('common.close')} onclick={() => dialog.close()}><X size={18} /></button>
    </header>
    <button class='theme-option system' type='button' data-palette='system' aria-pressed={!active} disabled={pending} onclick={() => choose('system')}>
      <Monitor size={16} />{t('general.themeSystem')}{#if !active}<Check size={15} />{/if}
    </button>
    {#each [false, true] as dark (dark)}
      <h4>{t(dark ? 'general.themeDark' : 'general.themeLight')}</h4>
      <div class='samples'>
        {#each THEMES.filter(theme => theme.dark === dark) as theme (theme.id)}
          <button type='button' class='theme-option' data-palette={theme.id} title={theme.name} disabled={pending}
            aria-pressed={value === theme.id} onclick={() => choose(theme.id)}>
            <span class='palette' style:background={theme.bgColor} style:color={theme.primaryColor}></span>
            {t(`general.palettes.${theme.id}`)}
            {#if theme.id === value}<Check size={14} />{/if}
          </button>
        {/each}
      </div>
    {/each}
  </dialog>
</div>

<style>
  .theme-options { width:min(100%, 15rem); min-width:0; text-align:left; }
  button { display:flex; align-items:center; gap:8px; min-width:0; color:var(--color-base-content); background:var(--color-base-100); border:1px solid var(--color-base-300); border-radius:9px; font:500 13px/1.4 var(--ui-font); padding:9px 10px; cursor:pointer; }
  .trigger { width:100%; }
  .trigger :global(svg:last-child), .theme-option :global(svg:last-child) { margin-left:auto; }
  button:hover { background:var(--surface-hover); }
  button:disabled { cursor:wait; }
  dialog { margin:auto; width:min(660px,94vw); max-height:90dvh; overflow:auto; padding:22px; border:1px solid var(--color-base-300); border-radius:16px; color:var(--color-base-content); background:var(--color-base-100); box-shadow:var(--shadow-panel); }
  dialog::backdrop { background:#090e1d55; }
  header { display:flex; align-items:center; justify-content:space-between; font-size:17px; margin-bottom:14px; }
  .dismiss { border:none; padding:5px; }
  .system { width:100%; }
  .samples { display:grid; gap:8px; grid-template-columns:repeat(auto-fit,minmax(min(135px,100%),1fr)); }
  .theme-option[aria-pressed=true] { background:var(--surface-tint); color:var(--color-primary); border-color:currentColor; font-weight:650; }
  .palette { display:flex; align-items:center; justify-content:center; width:24px; height:21px; border:1px solid #8886; border-radius:6px; flex:none; }
  .palette::before { content:''; width:12px; height:9px; border-radius:3px; background:currentColor; }
  h4 { color:var(--ink-muted); font-size:13px; margin:18px 0 8px; }
</style>
