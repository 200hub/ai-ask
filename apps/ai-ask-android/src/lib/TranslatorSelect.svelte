<script lang='ts'>
  import { i18n } from 'ai-ask-shared/i18n'
  import { BUILT_IN_TRANSLATION_PLATFORMS } from 'ai-ask-shared/platforms'
  import { translationPreferences } from './translation.svelte'

  const { value, label, onselect }: {
    value: string
    label: string
    onselect: (id: string) => void
  } = $props()
</script>

<select aria-label={label} {value} disabled={translationPreferences.busy} onchange={event => onselect(event.currentTarget.value)}>
  {#each BUILT_IN_TRANSLATION_PLATFORMS as platform (platform.id)}
    <option value={platform.id}>{i18n.t(`android.translation.${platform.id}`, platform.name)}</option>
  {/each}
</select>
