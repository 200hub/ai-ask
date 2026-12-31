<script lang='ts'>
  import { Browser } from '@capacitor/browser'
  import { capacitor } from '@h-ai/capacitor'
  import { i18n } from 'ai-ask-shared/i18n'
  import { onMount } from 'svelte'
  import { ModelPage } from './native'

  const { address, name, translationFocus }: { address: string, name: string, translationFocus?: boolean } = $props()
  const t = i18n.t
  let viewport = $state<HTMLDivElement>()
  let failed = $state(false)
  let openFailed = $state(false)
  let attempt = $state(0)
  const navigation = $derived({ url: address, revision: attempt })

  onMount(() => {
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

  // 只在地址或容器改变时重建网页。同步检查及键盘引起的尺寸调整不会重新导航。
  $effect(() => {
    const current = navigation
    failed = false
    openFailed = false
    if (current.url && capacitor.isNative())
      return () => { void ModelPage.hide() }
  })

  // 切换精简模式只更新同一网页的样式，不销毁输入和译文。
  $effect(() => {
    const container = viewport
    const current = navigation
    const focus = translationFocus
    if (!container || !capacitor.isNative())
      return
    let disposed = false
    const layout = () => {
      const { left, top, width, height } = container.getBoundingClientRect()
      if (disposed || current !== navigation || failed || !width || !height)
        return
      void ModelPage.show({ url: current.url, translationFocus: focus, left, top, width, height, viewport: window.innerWidth }).catch(() => {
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
    }
  })

  /** 只在网页确实有历史记录时消耗系统返回键。 @example await site.back() */
  export async function back(): Promise<boolean> {
    return !failed && capacitor.isNative() && await ModelPage.back().then(result => result.handled, () => false)
  }

  /** 刷新时重建当前网页，不复用上次失败的导航。 @example site.reload() */
  export function reload() {
    attempt++
  }

  /** 用系统浏览器打开当前平台的入口地址。 @example await site.open() */
  export async function open() {
    const url = address
    openFailed = false
    try {
      if (capacitor.isNative())
        await Browser.open({ url })
      else
        window.open(url, '_blank', 'noopener,noreferrer')
    }
    catch {
      if (url === address)
        openFailed = true
    }
  }
</script>

{#if openFailed}
  <p class='notice error' role='alert'>{t('android.models.openFailed')}</p>
{/if}
{#if capacitor.isNative()}
  <div class='website-viewport' bind:this={viewport}>
    {#if failed}
      <p class='notice error' role='alert'>{t('android.models.unavailable')}</p>
      <button type='button' class='secondary' onclick={reload}>{t('android.retry')}</button>
      <button type='button' class='primary' onclick={open}>{t('android.models.browser')}</button>
    {:else}
      <p class='notice' role='status'>{name} · {t('android.models.loading')}</p>
    {/if}
  </div>
{:else}
  {#key attempt}
    <iframe class='website-viewport' title={name} src={address} sandbox='allow-scripts allow-forms' referrerpolicy='no-referrer'></iframe>
  {/key}
{/if}
