<script lang='ts'>
  import type { AIPlatform } from 'ai-ask-shared/platforms'
  import type { Workspace } from './workspace.svelte'
  import { Browser } from '@capacitor/browser'
  import { capacitor } from '@h-ai/capacitor'
  import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, Layers3, Plus, Search, SlidersHorizontal, Trash2 } from '@lucide/svelte'
  import { platformConfigUrlSchema } from 'ai-ask-contract'
  import { i18n } from 'ai-ask-shared/i18n'
  import { errorText } from './cloud'
  import { MOBILE } from './constants'

  const { workspace }: { workspace: Workspace } = $props()
  const t = i18n.t
  let managing = $state(false)
  let adding = $state(false)
  let search = $state('')
  let name = $state('')
  let url = $state('')
  let error = $state('')
  let pending = $state(false)
  let dialog = $state<HTMLDialogElement>()
  let removing = $state<AIPlatform>()
  const catalog = $derived([...workspace.library.platformConfig.platforms].sort((left, right) => left.sortOrder - right.sortOrder))
  const visible = $derived(catalog.filter(platform => platform.enabled
    && `${platform.name} ${hostname(platform.url)}`.toLowerCase().includes(search.trim().toLowerCase())))

  export function back(): boolean {
    if (adding) {
      adding = false
      return true
    }
    if (!managing)
      return false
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

  async function open(platform: AIPlatform) {
    error = ''
    const address = platformConfigUrlSchema.safeParse(platform.url)
    if (!address.success) {
      error = t('android.models.invalidPlatform')
      return
    }
    try {
      if (capacitor.isNative())
        await Browser.open({ url: address.data })
      else
        window.open(address.data, '_blank', 'noopener,noreferrer')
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

{#snippet icon(platform: AIPlatform)}
  <span class='platform-icon'>
    {#if platform.icon && !platform.isCustom}
      <img src={platform.icon} alt='' width='26' height='26' />
    {:else}
      <Layers3 size={22} />
    {/if}
  </span>
{/snippet}

<section aria-labelledby='models-title'>
  <div class='section-heading'>
    <div>
      {#if managing}
        <button type='button' class='text-button back' onclick={() => navigating(false)}><ArrowLeft size={17} />{t('android.tabs.models')}</button>
      {/if}
      <h1 id='models-title'>{t(managing ? 'android.models.manage' : 'android.models.title')}</h1>
    </div>
    {#if managing}
      <button type='button' class='icon-button' aria-label={t('android.models.add')} onclick={() => { adding = !adding }}><Plus size={22} /></button>
    {:else}
      <button type='button' class='icon-button' aria-label={t('android.models.manage')} onclick={() => navigating(true)}><SlidersHorizontal size={20} /></button>
    {/if}
  </div>

  {#if error}<p class='notice error' role='alert'>{error}</p>{/if}

  {#if managing}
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
  {:else}
    <label class='search-field'>
      <Search size={19} aria-hidden='true' />
      <input type='search' aria-label={t('android.models.search')} placeholder={t('android.models.search')} bind:value={search} />
    </label>
    <div class='platform-grid'>
      {#each visible as platform (platform.id)}
        <button type='button' class='platform-card' onclick={() => open(platform)}>
          <span class='platform-top'>{@render icon(platform)}<ArrowUpRight size={17} strokeWidth={1.75} /></span>
          <strong>{platform.name}</strong>
          <small>{hostname(platform.url)}</small>
        </button>
      {:else}
        <p class='notice'>{t(search ? 'android.models.noMatches' : 'android.models.noEnabled')}</p>
      {/each}
    </div>
  {/if}
</section>
