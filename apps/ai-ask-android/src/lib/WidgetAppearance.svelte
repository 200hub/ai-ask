<script lang='ts'>
  import type { WidgetStyle } from './widgetStyle'
  import { Check } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { widgetPreferences } from './widgetPreferences.svelte'
  import { borders, inks, outlines, resolveWidgetStyle } from './widgetStyle'

  const { id }: { id: string } = $props()
  const style = $derived(widgetPreferences.styles.get(id))
  const colors = Object.keys(inks) as WidgetStyle['ink'][]
  const t = i18n.t
</script>

{#if style}
  {@const resolved = resolveWidgetStyle(style)}
  <section aria-label={t('android.notes.appearance.title')}>
    <div class='sample' aria-hidden='true'>
      <div style:color={resolved.ink} style:--edge={resolved.outline === 'none' ? 'transparent' : resolved.outline}
        style:border-color={resolved.border === 'none' ? 'transparent' : resolved.border}>
        <span>{t('android.notes.appearance.preview')}</span>
        <span>{t('android.notes.appearance.preview')}</span>
      </div>
    </div>
    <div role='group' aria-label={t('android.notes.appearance.ink')} class='inks'>
      {#each colors as ink (ink)}
        <button type='button' aria-label={t(`android.notes.appearance.${ink}`)} aria-pressed={style.ink === ink}
          onclick={() => widgetPreferences.updateStyle(id, { ink })}>
          <span style:background={inks[ink]} style:color={ink === 'black' ? 'white' : 'black'}>
            {#if style.ink === ink}<Check size={16} />{/if}
          </span>
        </button>
      {/each}
    </div>
    <div class='choices'>
      <label>{t('android.notes.appearance.outline')}
        <select value={style.outline} onchange={e => widgetPreferences.updateStyle(id, { outline: outlines[e.currentTarget.selectedIndex] })}>
          {#each outlines as option (option)}
            <option value={option}>{t(`android.notes.appearance.${option}`)}</option>
          {/each}
        </select>
      </label>
      <label>{t('android.notes.appearance.border')}
        <select value={style.border} onchange={e => widgetPreferences.updateStyle(id, { border: borders[e.currentTarget.selectedIndex] })}>
          {#each borders as option (option)}
            <option value={option}>{t(`android.notes.appearance.${option}`)}</option>
          {/each}
        </select>
      </label>
    </div>
  </section>
{/if}

<style>
  section { font-size: 14px; }
  .sample { padding: 8px; background: linear-gradient(110deg, #e9dcc9, #b8d5ed 49.9%, #425277 50%, #162238); border-radius: 14px; }
  .sample div { display: flex; justify-content: space-around; border: 2px solid; border-radius: 10px; padding: 6px 0; font-weight: 600;
    text-shadow: 1px 0 var(--edge), -1px 0 var(--edge), 0 1px var(--edge), 0 -1px var(--edge); }
  .inks, .choices { display: flex; gap: 4px; }
  .inks button { flex: 1; display: grid; place-items: center; background: none; border: 0; padding: 0; min-height: 48px; }
  .inks span { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 50%; border: 1px solid #7775; }
  .inks [aria-pressed="true"] span { outline: 2px solid var(--accent); outline-offset: 2px; }
  .choices { gap: 12px; padding-bottom: 10px; }
  label { flex: 1; display: grid; gap: 4px; min-width: 0; }
  select { background: var(--surface); color: var(--ink); min-height: var(--hai-touch-target-min); border-radius: var(--radius-field); border: 1px solid var(--line); padding: 0 8px; width: 100%; }
</style>
