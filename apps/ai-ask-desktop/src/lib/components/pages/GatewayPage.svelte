<script lang='ts'>
  import type { Endpoint } from '$lib/gateway/api'
  import type { Model } from '$lib/gateway/engine'
  import type { Message } from '$lib/gateway/turn'
  import MarkdownContent from '$lib/components/MarkdownContent.svelte'
  import { LocalApi } from '$lib/gateway/api'
  import { chat, discard, failureCode, resetClient } from '$lib/gateway/engine'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { knowledge } from '$lib/stores/knowledge.svelte'
  import { copyTextToClipboard } from '$lib/utils/clipboard'
  import { BUILT_IN_AI_PLATFORMS, WEB_MODELS } from '$lib/utils/constants'
  import { logger } from '$lib/utils/logger'
  import { ArrowUp, Check, Copy, Globe, Languages, Lightbulb, ListChecks, Plug, Plus, RotateCcw, ShieldCheck, Square, X } from '@lucide/svelte'
  import { onDestroy, tick } from 'svelte'

  type Thread = {
    messages: Message[]
    draft: string
    prompt: string
    partial: string
    error: string
    controller?: AbortController
  }

  const t = i18n.t
  const models = WEB_MODELS.ids.map(id => ({ id, site: BUILT_IN_AI_PLATFORMS.find(p => p.id === id)! }))
  const hints = [{ id: 'ideas', icon: Lightbulb }, { id: 'outline', icon: ListChecks }, { id: 'translate', icon: Languages }]
  const blank = (): Thread => ({ messages: [], draft: '', prompt: '', partial: '', error: '' })
  const threads = $state<Record<Model, Thread>>({ deepseek: blank(), qianwen: blank(), doubao: blank() })
  let model = $state<Model>('deepseek')
  const site = $derived(models.find(item => item.id === model)!.site)
  const thread = $derived(threads[model])
  const busy = $derived(Boolean(thread.controller))
  const needsWebsite = $derived(['login', 'challenge', 'format', 'interrupted', 'webview', 'upstream', 'empty', 'draft', 'unavailable'].includes(thread.error))
  let input: HTMLTextAreaElement
  let scroll: HTMLDivElement
  let pinned = true
  let copied = $state('')
  let copyTimer: ReturnType<typeof setTimeout>
  let copyFailed = $state(false)
  let panel = $state(false)
  const api = new LocalApi()
  let endpoint = $state<Endpoint>()
  let port = $state<number>(WEB_MODELS.port)
  let switching = $state(false)
  let apiError = $state(false)
  const base = $derived(`http://127.0.0.1:${endpoint?.port ?? port ?? ''}/v1`)

  $effect(() => {
    if (knowledge.question && !busy && appState.currentView === 'gateway') {
      thread.draft = [thread.draft.trim(), knowledge.question].filter(Boolean).join('\n\n')
      knowledge.question = ''
      void tick().then(() => input?.focus())
    }
  })

  async function follow(force = false) {
    await tick()
    if (scroll && (force || pinned))
      scroll.scrollTop = scroll.scrollHeight
  }

  function choose(id: Model) {
    model = id
    pinned = true
    void follow(true)
    input?.focus()
  }

  function fresh() {
    if (busy)
      return
    void discard('app', model)
    threads[model] = blank()
    input?.focus()
  }

  async function copy(key: string, value: string) {
    clearTimeout(copyTimer)
    copyFailed = false
    try {
      await copyTextToClipboard(value)
      copied = key
    }
    catch {
      copyFailed = true
    }
    copyTimer = setTimeout(() => {
      copied = ''
      copyFailed = false
    }, 1800)
  }

  async function toggle() {
    apiError = false
    switching = true
    try {
      if (endpoint) {
        await api.disable()
        endpoint = undefined
        copied = ''
      }
      else {
        endpoint = await api.enable(port)
      }
    }
    catch {
      apiError = true
    }
    finally {
      switching = false
    }
  }

  async function send() {
    const id = model
    const current = threads[id]
    const prompt = current.draft.trim()
    if (!prompt || current.draft.length > WEB_MODELS.maxPrompt || current.controller)
      return
    current.error = ''
    current.prompt = prompt
    current.draft = ''
    current.partial = ''
    const controller = new AbortController()
    current.controller = controller
    const messages: Message[] = [...current.messages, { role: 'user', content: prompt }]
    pinned = true
    void follow(true)
    try {
      const answer = await chat('app', id, messages, controller.signal, (text) => {
        current.partial += text
        if (id === model)
          void follow()
      })
      current.messages = [...messages, { role: 'assistant', content: answer }]
      current.partial = ''
      current.prompt = ''
    }
    catch (error) {
      current.error = failureCode(error)
      current.draft ||= prompt
    }
    finally {
      current.controller = undefined
      if (id === model)
        void follow()
    }
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      void send()
    }
  }

  onDestroy(() => {
    clearTimeout(copyTimer)
    knowledge.question = ''
    for (const item of Object.values(threads))
      item.controller?.abort()
    resetClient('app')
    void api.disable().catch((error) => {
      logger.error('Failed to stop local API', error)
      appState.setError(t('gateway.stopFailed'))
    })
  })
</script>

<section class='gateway' aria-label={t('gateway.title')}>
  <div class='bar'>
    <div class='models' role='group' aria-label={t('gateway.models')}>
      {#each models as option (option.id)}
        <button class='model' aria-pressed={model === option.id} onclick={() => choose(option.id)}>
          <img src={option.site.icon} alt='' />{option.site.name}
          {#if threads[option.id].controller}<span class='pulse'></span>{/if}
        </button>
      {/each}
    </div>
    <div class='tools'>
      <button class='tool' disabled={busy} onclick={fresh}><Plus size={17} />{t('gateway.new')}</button>
      <button class='tool api' aria-expanded={panel} onclick={() => panel = !panel}>
        <Plug size={16} />{t('gateway.api')}{#if endpoint}<span class='dot'></span>{/if}
      </button>
    </div>
  </div>
  <div class='body'>
    <div class='chat'>
      <div class='stream' bind:this={scroll} onscroll={() => pinned = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 70}>
        {#if !thread.messages.length && !thread.prompt}
          <div class='empty'>
            <div class='emblem'><img src={site.icon} alt='' /></div>
            <h2>{t('gateway.greeting')}</h2>
            <p>{t('gateway.intro')}</p>
            <div class='hints'>
              {#each hints as hint (hint.id)}
                <button onclick={() => {
                  thread.draft = t(`gateway.${hint.id}Prompt`)
                  input.focus()
                }}>
                  <hint.icon size={16} />{t(`gateway.${hint.id}`)}
                </button>
              {/each}
            </div>
          </div>
        {:else}
          <div class='messages'>
            {#each thread.messages as message, i (message)}
              {#if message.role === 'user'}
                <div class='question'>{message.content}</div>
              {:else}
                <article>
                  <header><img src={site.icon} alt='' />{site.name}
                    <button class='icon' title={t('gateway.copy')} aria-label={t('gateway.copy')} onclick={() => copy(model + i, message.content)}>
                      {#if copied === model + i}<Check size={15} />{:else}<Copy size={15} />{/if}
                    </button>
                  </header>
                  <div class='markdown-content'><MarkdownContent content={message.content} scope={model + i} /></div>
                </article>
              {/if}
            {/each}
            {#if thread.prompt}
              <div class='question'>{thread.prompt}</div>
              {#if thread.partial || busy}
                <article>
                  <header><img src={site.icon} alt='' />{site.name}</header>
                  {#if thread.partial}
                    <div class='partial' class:live={busy}>{thread.partial}</div>
                  {:else}
                    <div class='waiting' role='status'><span class='pulse'></span>{t('gateway.waiting')}</div>
                  {/if}
                </article>
              {/if}
              {#if thread.error}
                <div class='failure' class:access={needsWebsite} role='alert'>
                  <span>{t(`gateway.${thread.error}`)}</span>
                  {#if needsWebsite}
                    <button onclick={() => appState.switchToChatView(site)}><Globe size={15} />{t('gateway.web')}</button>
                  {:else}
                    <button disabled={!thread.draft.trim()} onclick={send}><RotateCcw size={14} />{t('gateway.retry')}</button>
                  {/if}
                </div>
              {/if}
            {/if}
          </div>
        {/if}
      </div>
      <div class='footer'>
        <div class='composer'>
          <textarea rows='2' bind:this={input} bind:value={thread.draft} maxlength={WEB_MODELS.maxPrompt}
            aria-label={t('gateway.placeholder')} placeholder={t('gateway.placeholder')} onkeydown={onKey}></textarea>
          <div class='bottom'>
            <button class='web' onclick={() => appState.switchToChatView(site)}><Globe size={15} />{t('gateway.web')}</button>
            <span class='shortcut'>{t('gateway.shortcut')}</span>
            {#if busy}
              <button class='send' title={t('gateway.stop')} aria-label={t('gateway.stop')} onclick={() => thread.controller?.abort()}><Square size={15} fill='currentColor' /></button>
            {:else}
              <button class='send' title={t('gateway.send')} aria-label={t('gateway.send')} disabled={!thread.draft.trim() || thread.draft.length > WEB_MODELS.maxPrompt} onclick={send}><ArrowUp size={20} /></button>
            {/if}
          </div>
        </div>
        <p class='notice'>{t(thread.draft.length > WEB_MODELS.maxPrompt ? 'knowledge.long' : 'gateway.notice')}</p>
      </div>
    </div>

    {#if panel}
      <aside aria-label={t('gateway.api')}>
        <div class='panel-title'>
          <h2>{t('gateway.api')}</h2>
          <button class='icon' aria-label={t('gateway.close')} onclick={() => panel = false}><X size={18} /></button>
        </div>
        <p class='api-intro'>{t('gateway.apiIntro')}</p>
        <div class='toggle-row'>
          <span class:online={endpoint}><span class='dot'></span>{t(endpoint ? 'gateway.running' : 'gateway.off')}</span>
          <button class='toggle' role='switch' aria-checked={Boolean(endpoint)} aria-label={t('gateway.enable')}
            disabled={switching || (!endpoint && (!Number.isInteger(port) || port < 1024 || port > 65535))} onclick={toggle}></button>
        </div>
        <p class='security'><ShieldCheck size={17} />{t('gateway.security')}</p>
        {#if apiError}<div class='failure' role='alert'>{t('gateway.portError')}</div>{/if}
        {#if !endpoint}
          <label>{t('gateway.port')}<input type='number' min='1024' max='65535' bind:value={port} disabled={switching} /></label>
        {/if}
        <div class='field'>
          <strong>{t('gateway.url')}</strong>
          <button class='value' disabled={!endpoint} aria-label={t('gateway.copyUrl')} onclick={() => copy('base', base)}>
            <code>{base}</code>{#if copied === 'base'}<Check size={15} />{:else}<Copy size={15} />{/if}
          </button>
        </div>
        <div class='field'>
          <strong>{t('gateway.key')}</strong>
          <button class='value' disabled={!endpoint} aria-label={t('gateway.copyKey')} onclick={() => endpoint && copy('key', endpoint.key)}>
            <code>{endpoint ? 'sk-ask-••••••••••••••••' : t('gateway.noKey')}</code>
            {#if copied === 'key'}<Check size={15} />{:else}<Copy size={15} />{/if}
          </button>
        </div>
        <div class='field'>
          <strong>{t('gateway.models')}</strong>
          {#each models as option (option.id)}
            <button class='row' onclick={() => copy(`id-${option.id}`, option.id)}>
              <img src={option.site.icon} alt='' /><code>{option.id}</code>
              {#if copied === `id-${option.id}`}<Check size={14} />{:else}<Copy size={14} />{/if}
            </button>
          {/each}
        </div>
      </aside>
    {/if}
  </div>
  {#if copied || copyFailed}<span class='feedback' role='status'>{t(copyFailed ? 'gateway.copyFailed' : 'gateway.copied')}</span>{/if}
</section>

<style>
  .gateway, .chat, .empty { display:flex; flex-direction:column; }
  .gateway { position:relative; height:100%; color:var(--text-primary); font-size:14px; }
  button { display:inline-flex; align-items:center; justify-content:center; gap:7px; border:1px solid transparent; background:none; color:var(--text-secondary); font-size:13px; border-radius:9px; padding:7px 10px; cursor:pointer; transition:background .14s, color .14s; }
  button:hover:not(:disabled) { background:var(--bg-tertiary); color:var(--text-primary); }
  button:disabled { opacity:.58; cursor:default; }
  img { width:20px; height:20px; object-fit:contain; }
  .bar, .models, .tools, .bottom, header, .toggle-row, .panel-title, label { display:flex; align-items:center; gap:8px; }
  .bar, .panel-title, .toggle-row, label { justify-content:space-between; }
  .bar { min-height:64px; padding:10px 24px; border-bottom:1px solid var(--border-color); }
  .models { gap:4px; }
  .model { font-weight:500; padding:8px 14px; }
  .model[aria-pressed='true'], .api[aria-expanded='true'] { color:var(--accent-color); background:var(--accent-soft); }
  .tools .api { border-color:var(--border-color); }
  .tools button { white-space:nowrap; }
  .body { display:flex; flex:1; min-height:0; }
  .chat { min-width:0; flex:1; }
  .stream { flex:1; min-height:0; overflow-y:auto; display:flex; flex-direction:column; }
  .empty { align-items:center; margin:auto; padding:24px 12px; text-align:center; }
  .emblem { display:grid; place-items:center; width:70px; height:70px; border-radius:23px; background:#fff; box-shadow:0 0 0 1px var(--border-color), 0 10px 25px rgb(13 58 64 / 8%); margin-bottom:22px; }
  .emblem img { width:46px; height:46px; }
  .empty h2 { font-size:clamp(22px,2.2vw,30px); font-weight:600; letter-spacing:-.5px; }
  p { font-size:13px; color:var(--text-secondary); line-height:1.7; }
  .empty p { margin:10px 0 24px; font-size:14px; }
  .hints { display:flex; flex-wrap:wrap; justify-content:center; gap:10px; }
  .hints button { border-color:var(--border-color); padding:10px 14px; border-radius:20px; }
  .hints :global(svg) { color:var(--accent-color); }
  .messages, .footer { width:min(760px, calc(100% - 56px)); margin-inline:auto; }
  .messages { display:flex; flex-direction:column; gap:24px; padding-block:30px; font-size:15px; line-height:1.75; overflow-wrap:anywhere; }
  .question { align-self:flex-end; max-width:85%; white-space:pre-wrap; background:var(--accent-soft); padding:10px 16px; border-radius:16px 16px 4px 16px; }
  header { font-size:14px; font-weight:600; margin-bottom:6px; }
  .icon { width:30px; height:30px; padding:0; color:var(--text-tertiary); }
  .partial { white-space:pre-wrap; }
  .live::after { content:''; display:inline-block; width:3px; height:1em; margin-left:3px; background:var(--accent-color); animation:pulse 1s infinite; }
  .markdown-content :global(p) { margin-block:6px; }
  .markdown-content :global(:is(ul,ol)) { padding-inline-start:1.5em; }
  .markdown-content :global(pre) { white-space:pre-wrap; padding:14px; background:var(--bg-secondary); border-radius:10px; }
  .markdown-content { overflow-x:auto; }
  .waiting { display:flex; align-items:center; gap:8px; color:var(--text-secondary); font-size:13px; }
  .pulse, .dot { display:inline-block; width:7px; height:7px; border-radius:50%; background:currentColor; }
  .pulse { background:var(--accent-color); animation:pulse 1.3s infinite; }
  @keyframes pulse { 50% { opacity:.25; } }
  @media (prefers-reduced-motion: reduce) { .pulse, .live::after { animation:none; } }
  .footer { padding:10px 0 16px; }
  .composer { background:var(--bg-primary); border:1px solid var(--border-color); box-shadow:var(--shadow-panel); padding:16px 14px 12px; border-radius:19px; }
  .composer:focus-within { border-color:var(--accent-color); }
  textarea { field-sizing:content; resize:none; display:block; min-height:50px; max-height:150px; width:100%; color:inherit; padding:0 4px; line-height:1.6; outline:none; border:none; font-size:15px; background:none; }
  textarea::placeholder { color:var(--text-tertiary); }
  .bottom { margin-top:8px; }
  .web { padding:6px; }
  .shortcut { margin-left:auto; color:var(--text-tertiary); font-size:12px; }
  .send, .send:hover:not(:disabled) { background:var(--accent-color); color:var(--text-on-accent); width:36px; height:36px; border-radius:50%; padding:0; }
  .send:hover:not(:disabled) { background:var(--accent-hover); }
  .notice { margin-top:10px; color:var(--text-tertiary); text-align:center; font-size:12px; }
  aside { width:316px; padding:22px; border-left:1px solid var(--border-color); background:var(--bg-secondary); overflow:auto; }
  .panel-title h2 { font-size:17px; font-weight:600; }
  aside p { margin-top:8px; }
  .toggle-row { margin-block:18px; font-size:13px; font-weight:500; color:var(--text-secondary); }
  .toggle-row .dot { margin-right:8px; }
  .api .dot, .online { color:var(--success-color); }
  .toggle { position:relative; width:38px; height:22px; border-radius:14px; background:var(--ink-quiet); }
  .toggle::after { content:''; width:16px; height:16px; background:var(--bg-primary); border-radius:50%; position:absolute; left:2px; transition:transform .14s; }
  .toggle[aria-checked='true'], .toggle[aria-checked='true']:hover { background:var(--accent-color); }
  .toggle[aria-checked='true']::after { transform:translateX(16px); }
  .toggle[aria-checked='false']:hover:not(:disabled) { background:var(--text-secondary); }
  label, .field strong { display:flex; align-items:center; font-weight:500; font-size:13px; margin-bottom:8px; }
  input { width:106px; color:inherit; font-size:13px; padding:7px 9px; border:1px solid var(--border-color); border-radius:8px; background:var(--bg-primary); }
  .field { margin-top:18px; }
  .value, .row { width:100%; justify-content:space-between; padding:10px; border-radius:8px; }
  .value { background:var(--bg-primary); border-color:var(--border-color); }
  code { font:12px/1.5 Consolas,monospace; color:var(--text-primary); }
  .row { padding:8px; gap:10px; }
  .row code { margin-right:auto; font-size:13px; }
  .security { margin:0 0 16px; padding:9px; border-radius:8px; background:var(--accent-soft); font-size:12px; display:flex; align-items:flex-start; gap:7px; color:var(--text-primary); }
  .security :global(svg) { flex-shrink:0; color:var(--accent-color); margin-top:2px; }
  .failure { display:flex; align-items:center; flex-wrap:wrap; justify-content:space-between; gap:8px; border-radius:10px; padding:10px 14px; color:var(--error-color); background:var(--error-tint); font-size:13px; }
  .failure button { color:inherit; padding:4px; }
  .failure.access { color:var(--text-primary); background:var(--surface-tint); }
  .failure.access button { color:var(--color-primary); font-weight:600; }
  .feedback { position:absolute; bottom:24px; left:50%; transform:translateX(-50%); background:var(--text-primary); color:var(--bg-primary); border-radius:18px; padding:7px 16px; box-shadow:var(--shadow-sm); }
  @media (max-height:670px) {
    .security { margin-bottom:8px; padding:6px; line-height:1.35; }
    .api-intro { font-size:12px; line-height:1.4; margin-top:3px; }
    .field { margin-top:8px; }
    .field strong { margin-bottom:3px; }
    .toggle-row { margin-block:6px; }
    .value, .row { padding:4px 8px; }
    .gateway aside { padding-block:10px; }
    .messages { gap:14px; padding-block:18px; }
    .composer { padding:10px; }
    .bottom { margin-top:3px; }
    .notice { margin-top:6px; }
    .empty { padding:10px; } .emblem { width:52px; height:52px; border-radius:16px; margin-bottom:12px; }
    .emblem img { width:36px; height:36px; } .empty p { margin:6px 0 14px; } .footer { padding-bottom:8px; }
  }
  @media (max-width:1030px) {
    .bar { padding-inline:14px; } .model { padding:7px 10px; }
    .messages, .footer { width:calc(100% - 36px); } aside { width:290px; padding:16px; }
    .hints { gap:6px; } .hints button { padding:8px 10px; } .shortcut { font-size:11px; }
  }
</style>
