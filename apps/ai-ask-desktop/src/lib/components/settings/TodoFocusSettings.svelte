<script lang='ts'>
  import type { DisplayOptions } from '$lib/utils/todo-focus'
  import { i18n } from '$lib/i18n'
  import { desktopNotesStore } from '$lib/stores/desktop-notes.svelte'
  import { displayOptions } from '$lib/stores/note-display.svelte'
  import { TODO_FOCUS } from '$lib/utils/constants'
  import { logger } from '$lib/utils/logger'
  import { invoke } from '@tauri-apps/api/core'
  import { onMount } from 'svelte'

  const t = i18n.t
  const options = $derived(displayOptions.value)
  const enabled = $derived(displayOptions.ready && desktopNotesStore.displayOwner !== undefined)
  const windows = /Windows/i.test(navigator.userAgent)
  let monitors = $state<[string, string][]>([])
  let draft = $state<Partial<DisplayOptions>>({})
  const status = $derived.by(() => {
    if (displayOptions.unavailable || displayOptions.failed)
      return t('desktopNotes.focus.failed')
    if (displayOptions.paused)
      return t('desktopNotes.focus.paused')
    if (!options.enabled)
      return t('desktopNotes.focus.description')
    if (!displayOptions.count)
      return t('desktopNotes.focus.empty')
    if (displayOptions.actualPosition === 'hidden')
      return t('desktopNotes.focus.hidden')
    if (options.position === 'taskbar' && displayOptions.actualPosition === 'bottom')
      return t('desktopNotes.focus.fallback')
    return i18n.format('desktopNotes.focus.count', { count: displayOptions.count })
  })

  onMount(() => {
    void invoke<[string, string][]>('todo_focus_displays').then(value => monitors = value).catch(error => logger.warn('Could not list reminder displays', error))
  })
</script>

{#snippet slider(key: 'paper' | 'offset' | 'transparency', max: number)}
  <label class='range'>
    <span>{t(`desktopNotes.focus.${key}`)}</span>
    <input type='range' min='0' {max} step='5' value={draft[key] ?? options[key]} disabled={!enabled}
      oninput={event => draft[key] = event.currentTarget.valueAsNumber}
      onchange={(event) => {
        displayOptions.update({ [key]: event.currentTarget.valueAsNumber })
        draft = {}
      }} />
    <output>{draft[key] ?? options[key]}%</output>
  </label>
{/snippet}

<div class='setting-group focus-settings'>
  {@render slider('paper', TODO_FOCUS.MAX_PAPER)}
  <div class='setting-item'>
    <div class='setting-label'>
      <span class='label-text'>{t('desktopNotes.focus.enabled')}</span>
      <span class='label-description' role='status'>{status}</span>
    </div>
    {#if displayOptions.paused}
      <button class='btn-secondary' type='button' onclick={() => displayOptions.update({ pausedUntil: 0 })}>{t('desktopNotes.focus.resume')}</button>
    {/if}
    <label class='toggle-switch'>
      <input type='checkbox' aria-label={t('desktopNotes.focus.enabled')} checked={options.enabled} disabled={!enabled}
        onchange={event => displayOptions.update({ enabled: event.currentTarget.checked, pausedUntil: 0 })} />
      <span class='toggle-slider'></span>
    </label>
  </div>
  {#if options.enabled}
    <fieldset disabled={!enabled}>
      <div class='choices'>
        <label><input type='checkbox' checked={options.high} onchange={e => displayOptions.update({ high: e.currentTarget.checked })} />{t('desktopNotes.focus.high')}</label>
        <label><input type='checkbox' checked={options.overdue} onchange={e => displayOptions.update({ overdue: e.currentTarget.checked })} />{t('desktopNotes.focus.overdue')}</label>
        <select aria-label={t('desktopNotes.todo.deadline')} value={options.days} onchange={e => displayOptions.update({ days: Number(e.currentTarget.value) })}>
          {#each TODO_FOCUS.DAYS as days (days)}
            <option value={days}>{days === -1 ? t('desktopNotes.focus.noDue') : days === 0 ? t('desktopNotes.todo.due.today') : i18n.format('desktopNotes.focus.days', { days })}</option>
          {/each}
        </select>
      </div>
      <div class='choices'>
        <div class='positions' role='group' aria-label={t('desktopNotes.focus.position')}>
          {#each TODO_FOCUS.POSITIONS as position (position)}
            {#if windows || position !== 'taskbar'}
              <button type='button' data-position={position} aria-pressed={options.position === position}
                onclick={() => displayOptions.update({ position })}>{t(`desktopNotes.focus.${position}`)}</button>
            {/if}
          {/each}
        </div>
        <select aria-label={t('desktopNotes.focus.background')} value={options.background}
          onchange={e => displayOptions.update({ background: e.currentTarget.value as DisplayOptions['background'] })}>
          {#each TODO_FOCUS.BACKGROUNDS as background (background)}
            <option value={background}>{t(`desktopNotes.focus.${background}`)}</option>
          {/each}
        </select>
      </div>
      {#if options.position !== 'taskbar'}
        {#if monitors.length > 1 || options.monitor}
          <select aria-label={t('desktopNotes.focus.display')} value={options.monitor} onchange={e => displayOptions.update({ monitor: e.currentTarget.value })}>
            <option value=''>{t('desktopNotes.focus.primary')}</option>
            {#each monitors as [id, name], i (id)}
              <option value={id}>{t('desktopNotes.focus.display')} {i + 1} · {name}</option>
            {/each}
          </select>
        {/if}
        {@render slider('offset', 100)}
      {/if}
      {@render slider('transparency', TODO_FOCUS.MAX_BAR)}
    </fieldset>
  {/if}
</div>

<style>
  .focus-settings, fieldset { display: grid; gap: 12px; min-width: 0; }
  fieldset { border: 0; padding: 0; margin: 0; }
  .choices, .range, .choices label, .positions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .choices, .range { font-size: 13px; }
  .choices { gap: 10px 16px; }
  .choices label { gap: 5px; }
  input { accent-color: var(--accent-color); }
  select, .positions { background: var(--bg-secondary); border-radius: 8px; color: var(--text-primary); border: 1px solid var(--border-color); }
  select { max-width: 100%; font: inherit; font-size: 13px; padding: 6px 8px; }
  .positions { padding: 3px; gap: 2px; }
  .positions button { background: none; border: 0; color: var(--text-secondary); cursor: pointer; padding: 5px 10px; border-radius: 5px; font: inherit;  border-radius: var(--radius-field); }
  .positions button:hover { color: var(--accent-color); }
  .positions button[aria-pressed=true] { color: var(--accent-color); border-color: var(--accent-color); background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent-color); }
  .range span { margin-right: auto; }
  .range input { flex: 0 1 180px; min-width: 64px; }
  output { min-width: 36px; text-align: right; font-variant-numeric: tabular-nums; }
  .choices label { min-height: 32px; cursor: pointer; }
  .range output { color: var(--accent-color); font-variant-numeric: tabular-nums; }
</style>
