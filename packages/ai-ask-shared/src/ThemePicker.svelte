<script module lang='ts'>
  export type ThemeMode = 'system' | 'light' | 'dark'
</script>

<script lang='ts'>
  import { Monitor, Moon, Sun } from '@lucide/svelte'
  import { i18n } from './i18n.svelte'

  const { value, disabled, onselect }: {
    value: ThemeMode
    disabled: boolean
    onselect: (theme: ThemeMode) => void
  } = $props()
  const options = [
    { value: 'system', label: 'general.themeSystem', icon: Monitor },
    { value: 'light', label: 'general.themeLight', icon: Sun },
    { value: 'dark', label: 'general.themeDark', icon: Moon },
  ] as const
</script>

<div class='theme-options' role='group' aria-label={i18n.t('general.theme')}>
  {#each options as option (option.value)}
    <button class='theme-option' type='button' aria-pressed={value === option.value} {disabled}
      onclick={() => value !== option.value && onselect(option.value)}>
      <option.icon size={17} />
      {i18n.t(option.label)}
    </button>
  {/each}
</div>

<style>
  .theme-options {
    display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
    min-width: 0; width: min(100%, 20rem); background: var(--color-base-200);
  }
  .theme-option {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px;
    min-height: var(--hai-touch-target-min); padding: 8px 4px 6px; font: 500 13px/1.35 var(--ui-font);
    border: none; border-bottom: 2px solid transparent; border-radius: 0;
    background: transparent; color: var(--ink-muted); overflow-wrap: anywhere; cursor: pointer;
  }
  .theme-option:hover { background: var(--surface-hover); color: var(--color-base-content); }
  .theme-option[aria-pressed=true] {
    background: var(--surface-tint); color: var(--color-primary); border-color: currentColor; font-weight: 650;
  }
  .theme-option:focus-visible { outline-offset: -2px; }
  .theme-option:disabled { cursor: wait; }
</style>
