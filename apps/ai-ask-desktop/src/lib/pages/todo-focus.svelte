<script lang='ts'>
  import type { FocusView } from '$lib/utils/todo-focus'
  import { TODO_FOCUS } from '$lib/utils/constants'
  import { logger } from '$lib/utils/logger'
  import { BellOff, CalendarCheck, ChevronRight } from '@lucide/svelte'
  import { invoke } from '@tauri-apps/api/core'
  import { emitTo, listen } from '@tauri-apps/api/event'
  import { applyAppearance as setAppearance } from 'ai-ask-shared/appearance'
  import { onMount, tick } from 'svelte'

  let view = $state.raw<FocusView | null>(null)

  $effect(() => {
    const theme = view?.theme ?? 'system'
    const system = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => setAppearance(theme, system.matches)
    apply()
    system.addEventListener('change', apply)
    return () => system.removeEventListener('change', apply)
  })

  onMount(() => {
    let revision = 0
    let disposed = false
    async function refresh() {
      const request = ++revision
      try {
        const next = await invoke<FocusView | null>('get_todo_focus')
        if (disposed || request !== revision)
          return
        view = next
        await tick()
        if (next && !disposed && request === revision)
          await invoke('present_todo_focus', { token: next.token })
      }
      catch (error) {
        if (request === revision)
          view = null
        logger.warn('Could not render Todo reminder', error)
      }
    }
    const listener = listen(TODO_FOCUS.CHANGED, () => void refresh())
    void listener.then(() => refresh()).catch(error => logger.warn('Failed to register reminder listener', error))
    return () => {
      disposed = true
      void listener.then(stop => stop()).catch(error => logger.warn('Could not remove reminder listener', error))
    }
  })

  function send(action: 'next' | 'pause' | 'open') {
    if (view)
      void emitTo('main', TODO_FOCUS.ACTION, { action, token: view.token }).catch(error => logger.warn('Reminder action failed', error))
  }
</script>

{#if view}
  <div class='focus' data-background={view.background} data-tone={view.tone}
    style:--strength={`${100 - view.transparency}%`}>
    <button class='jump' type='button' onclick={() => send('open')} aria-label={`${view.open} · ${view.text} · ${view.detail}`} title={view.text}>
      <span class='symbol'><CalendarCheck size={17} /></span>
      <span class='copy'><strong dir='auto'>{view.text}</strong><span class='detail'>{view.detail}</span></span>
    </button>
    {#if view.counter}
      <button class='next' type='button' onclick={() => send('next')} aria-label={view.next} title={view.next}>
        {view.counter}<ChevronRight size={14} />
      </button>
    {/if}
    <button class='pause' type='button' onclick={() => send('pause')} aria-label={view.pause} title={view.pause}><BellOff size={15} /></button>
  </div>
{/if}

<style>
  :global(html), :global(body) { background: transparent; }
  .focus { --surface: var(--color-base-100);
    --ink: var(--color-base-content);
    --symbol: #de630a;
    display: flex;
    align-items: center;
    padding: 2px 4px;
    border-radius: var(--hai-radius-md);
    background: color-mix(in srgb, var(--surface) var(--strength), transparent);
    color: var(--ink);
    height: 100%;
    font-size: 13px;
    text-shadow: 0 0 3px var(--surface);
    overflow: hidden;
    user-select: none; }
  .focus[data-background=navy] { --surface: #132642; --ink: #fff; }
  .focus[data-background=jade] { --surface: #103c38; --ink: #fff; }
  .focus[data-background=cream] { --surface: #fff7e7; --ink: #212d46; }
  .focus[data-tone=overdue] { --symbol: #ce3444; }
  .focus[data-tone=high] { --symbol: #7452c9; }
  button {
    background: transparent;
    color: inherit;
    text-shadow: inherit;
    font: inherit;
    border: 0;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 4px;
    cursor: pointer;
    border-radius: 6px;
  }
  button:hover, button:focus-visible { background: color-mix(in srgb, currentColor 10%, transparent); }
  .jump { min-width: 0; flex: 1; gap: 8px; justify-content: flex-start; }
  .symbol { width: 27px;
    height: 27px;
    background: var(--symbol);
    display: grid;
    place-items: center;
    border-radius: 9px;
    color: white;
    flex: none; }
  .copy { display: flex; flex-direction: column; text-align: start; min-width: 0; gap: 1px; }
  .copy > * { text-overflow: ellipsis; white-space: nowrap; overflow: hidden; line-height: 1.3; }
  .detail { font-size: 11.5px; }
  .next { font-size: 12px; font-variant-numeric: tabular-nums; }
  .pause { width: 28px; }
  @media (min-width: 310px) {
    .copy { flex-direction: row; align-items: center; gap: 10px; flex: 1; }
    .detail { margin-inline-start: auto; max-width: 53%; flex-shrink: 0; }
    .focus[data-background=auto] { --surface: #132642; --ink: #fff; }
  }
  .focus button:focus-visible { outline-offset: -2px; }
  .focus .detail { font-variant-numeric: tabular-nums; }
</style>
