<script lang='ts'>
  import type { AIPlatform } from 'ai-ask-shared/platforms'
  import type { Workspace } from './workspace.svelte'
  import { Browser } from '@capacitor/browser'
  import { capacitor } from '@h-ai/capacitor'
  import { ArrowDown, ArrowLeft, ArrowUp, ExternalLink, Plus, SlidersHorizontal, Trash2 } from '@lucide/svelte'
  import { platformConfigUrlSchema } from 'ai-ask-contract'
  import { i18n } from 'ai-ask-shared/i18n'
  import { onMount, tick } from 'svelte'
  import { errorText, getData } from './cloud'
  import { MOBILE } from './constants'
  import { modelOrder, recentModels } from './home'
  import { ModelPage } from './native'

  const { workspace }: { workspace: Workspace } = $props()
  const t = i18n.t
  let managing = $state(false)
  let adding = $state(false)
  let recent = $state<string[]>()
  let viewport = $state<HTMLDivElement>()
  let strip = $state<HTMLDivElement>()
  let failed = $state(false)
  let attempt = $state(0)
  let name = $state('')
  let url = $state('')
  let error = $state('')
  let pending = $state(false)
  let dialog = $state<HTMLDialogElement>()
  let removing = $state<AIPlatform>()
  const catalog = $derived([...workspace.library.platformConfig.platforms].sort((left, right) => left.sortOrder - right.sortOrder))
  const visible = $derived(modelOrder(catalog, recent ?? []))
  const active = $derived(recent && visible[0])
  const address = $derived(platformConfigUrlSchema.safeParse(active?.url).data)
  const preference = 'recent-models'

  onMount(() => {
    void loadRecent()
    if (!capacitor.isNative())
      return
    const listener = ModelPage.addListener('loadFailed', (event) => {
      if (event.url === address)
        failed = true
    })
    return () => {
      void listener.then(handle => handle.remove())
    }
  })

  async function loadRecent() {
    try {
      recent = recentModels(getData(await capacitor.preferences.get(preference)))
    }
    catch {
      recent = []
    }
  }

  async function select(id: string) {
    recent = recentModels(JSON.stringify(recent), id)
    error = ''
    await tick()
    strip?.scrollTo({ left: 0 })
    try {
      getData(await capacitor.preferences.set(preference, JSON.stringify(recent)))
    }
    catch {
      error = t('android.saveFailed')
    }
  }

  // 自动展示也计入最近使用，防止首次访问后同步目录改变覆盖了本机选择。
  $effect(() => {
    if (active && address && recent?.[0] !== active.id)
      void select(active.id)
  })

  // 只在地址或容器改变时重建网页。同步检查及键盘引起的尺寸调整不会重新导航。
  $effect(() => {
    const container = viewport
    const url = address
    if (!container || !url || !capacitor.isNative())
      return
    const revision = attempt
    failed = false
    let disposed = false
    const layout = () => {
      const { left, top, width, height } = container.getBoundingClientRect()
      if (disposed || revision !== attempt || failed || !width || !height)
        return
      void ModelPage.show({ url, left, top, width, height, viewport: window.innerWidth }).catch(() => {
        if (!disposed)
          failed = true
      })
    }
    const observer = new ResizeObserver(layout)
    observer.observe(container)
    window.addEventListener('resize', layout)
    return () => {
      disposed = true
      observer.disconnect()
      window.removeEventListener('resize', layout)
      void ModelPage.hide()
    }
  })

  export async function back(): Promise<boolean> {
    if (adding) {
      adding = false
      return true
    }
    if (!managing)
      return capacitor.isNative() && await ModelPage.back().then(result => result.handled, () => false)
    navigating(false)
    return true
  }

  function navigating(next: boolean) {
    managing = next
    adding = false
    error = ''
  }

  function hostname(address: string): string {
    try {
      return new URL(address).hostname
    }
    catch {
      return ''
    }
  }

  async function open() {
    error = ''
    if (!address) {
      error = t('android.models.invalidPlatform')
      return
    }
    try {
      if (capacitor.isNative())
        await Browser.open({ url: address })
      else
        window.open(address, '_blank', 'noopener,noreferrer')
    }
    catch {
      error = t('android.models.openFailed')
    }
  }

  async function persist(change: () => Promise<void>) {
    if (pending)
      return
    pending = true
    error = ''
    try {
      await change()
    }
    catch (failure) { error = errorText(failure, 'android.saveFailed') }
    finally { pending = false }
  }

  function reorder(id: string, offset: number) {
    return workspace.updatePlatforms((platforms) => {
      const ordered = [...platforms].sort((left, right) => left.sortOrder - right.sortOrder)
      const index = ordered.findIndex(platform => platform.id === id)
      const target = index + offset
      if (index < 0 || target < 0 || target >= ordered.length)
        return platforms
      const [platform] = ordered.splice(index, 1)
      ordered.splice(target, 0, platform)
      return ordered.map((item, position) => ({ ...item, sortOrder: position + 1 }))
    })
  }
</script>

{#if managing}
  <section class='model-settings' aria-labelledby='models-title'>
    <div class='section-heading'>
      <div>
        <button type='button' class='text-button back' onclick={() => navigating(false)}><ArrowLeft size={17} />{t('android.tabs.models')}</button>
        <h1 id='models-title'>{t('android.models.manage')}</h1>
      </div>
      <button type='button' class='icon-button' aria-label={t('android.models.add')} onclick={() => { adding = !adding }}><Plus size={22} /></button>
    </div>

    {#if error}<p class='notice error' role='alert'>{error}</p>{/if}

    {#if adding}
      <form class='card form' onsubmit={(event) => {
        event.preventDefault()
        void persist(async () => {
          await workspace.addPlatform(name, url)
          name = ''
          url = ''
          adding = false
        })
      }}>
        <label>{t('android.models.name')}<input bind:value={name} required maxlength={MOBILE.platformNameMax} /></label>
        <label>{t('android.models.address')}<input type='url' bind:value={url} required maxlength={MOBILE.platformUrlMax} placeholder='https://' autocapitalize='off' /></label>
        <button class='primary' disabled={pending}>{t('android.models.add')}</button>
      </form>
    {/if}
    <div class='card platform-settings'>
      {#each catalog as platform, index (platform.id)}
        <div class='platform-setting'>
          <label class='setting-info'>
            <input class='switch' type='checkbox' checked={platform.enabled} disabled={pending} onchange={() => persist(() => workspace.updatePlatforms(items => items.map(item => item.id === platform.id ? { ...item, enabled: !item.enabled } : item)))} />
            <span><strong>{platform.name}</strong><small>{hostname(platform.url)}</small></span>
          </label>
          <button class='plain-icon' type='button' aria-label={i18n.format('android.models.moveUp', { name: platform.name })} disabled={pending || index === 0} onclick={() => persist(() => reorder(platform.id, -1))}><ArrowUp size={17} /></button>
          <button class='plain-icon' type='button' aria-label={i18n.format('android.models.moveDown', { name: platform.name })} disabled={pending || index === catalog.length - 1} onclick={() => persist(() => reorder(platform.id, 1))}><ArrowDown size={17} /></button>
          {#if platform.isCustom}
            <button class='plain-icon danger-text' type='button' aria-label={i18n.format('android.models.remove', { name: platform.name })} disabled={pending} onclick={() => {
              removing = platform
              dialog?.showModal()
            }}><Trash2 size={17} /></button>
          {/if}
        </div>
      {/each}
    </div>
    <dialog bind:this={dialog} aria-labelledby='remove-platform-title'>
      {#if removing}
        <h2 id='remove-platform-title'>{i18n.format('android.models.remove', { name: removing.name })}</h2>
        <div class='dialog-actions'>
          <button type='button' class='secondary' onclick={() => dialog?.close()}>{t('android.cancel')}</button>
          <button type='button' class='danger' onclick={() => {
            const id = removing?.id
            dialog?.close()
            void persist(() => workspace.updatePlatforms(items => items.filter(item => item.id !== id)))
          }}>{t('android.notes.delete')}</button>
        </div>
      {/if}
    </dialog>
  </section>
{:else}
  <section class='model-view' aria-label={t('android.models.title')}>
    <div class='model-bar'>
      <div class='model-strip' bind:this={strip}>
        {#each visible as platform (platform.id)}
          <button type='button' class='platform-icon' title={platform.name} aria-label={platform.name} disabled={!recent}
            aria-pressed={active?.id === platform.id} onclick={() => select(platform.id)}>
            {#if platform.icon && !platform.isCustom}
              <img src={platform.icon} alt='' width='23' height='23' />
            {:else}
              <span>{platform.name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()}</span>
            {/if}
          </button>
        {/each}
      </div>
      <button type='button' class='plain-icon' disabled={!address} aria-label={t('android.models.browser')} onclick={open}><ExternalLink size={19} /></button>
      <button type='button' class='plain-icon' aria-label={t('android.models.manage')} onclick={() => navigating(true)}><SlidersHorizontal size={19} /></button>
    </div>
    {#if error}<p class='notice error' role='alert'>{error}</p>{/if}
    {#if !recent}
      <p class='notice' role='status'>{t('android.loading')}</p>
    {:else if !active}
      <p class='notice'>{t('android.models.noEnabled')}</p>
    {:else if !address}
      <p class='notice error' role='alert'>{t('android.models.invalidPlatform')}</p>
    {:else if capacitor.isNative()}
      <div class='model-viewport' bind:this={viewport}>
        {#if failed}
          <p class='notice error' role='alert'>{t('android.models.unavailable')}</p>
          <button type='button' class='secondary' onclick={() => { attempt++ }}>{t('android.retry')}</button>
          <button type='button' class='primary' onclick={open}>{t('android.models.browser')}</button>
        {:else}
          <p class='notice' role='status'>{active.name} · {t('android.models.loading')}</p>
        {/if}
      </div>
    {:else}
      <iframe class='model-viewport' title={active.name} src={address} sandbox='allow-scripts allow-forms' referrerpolicy='no-referrer'></iframe>
    {/if}
  </section>
{/if}
