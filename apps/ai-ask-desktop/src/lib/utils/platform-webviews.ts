import type { AIPlatform } from '$lib/types/platform'
import type { ChildWebviewBounds } from './childWebview'
import { ChildWebviewProxy } from './childWebview'
import { TIMING } from './constants'
import { logger } from './logger'

type Platform = Pick<AIPlatform, 'id' | 'url'>

/** 模型和翻译各自串行操作窗口。切走时打断等待，已经发出的原生操作仍按顺序收尾。 */
export class PlatformWebviews {
  private readonly views = new Map<string, ChildWebviewProxy>()
  private queue = Promise.resolve()
  private cancel?: () => void
  private visible?: ChildWebviewProxy

  constructor(
    private readonly bounds: () => Promise<ChildWebviewBounds>,
    private readonly prefix: 'ai-chat' | 'translator' = 'ai-chat',
    private readonly canFocus: () => boolean = () => true,
  ) {}

  private enqueue(action: () => Promise<void>) {
    const result = this.queue.then(action)
    this.queue = result.catch(() => {})
    return result
  }

  private async hide() {
    await this.visible?.hide()
    this.visible = undefined
  }

  deactivate() {
    this.cancel?.()
    return this.enqueue(() => this.hide())
  }

  isShowing(platformId: string, childId: string) {
    return childId === `${this.prefix}-${platformId}` && !!this.visible && this.visible === this.views.get(platformId)
  }

  /** 只有用户主动刷新才销毁原窗口。自动恢复只重新确认窗口和布局。 */
  activate(platform: Platform, proxy: string | null, reload = false) {
    this.cancel?.()
    let stale = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let wake: (() => void) | undefined
    const cancelled = new Promise<void>((resolve) => {
      this.cancel = () => {
        stale = true
        clearTimeout(timer)
        wake?.()
        resolve()
      }
    })
    const pause = (ms: number) => new Promise<void>((resolve) => {
      wake = resolve
      timer = setTimeout(resolve, ms)
    })
    const measure = async () => {
      // 首次排版和最小化恢复期间可能暂时没有内容区，不要关闭或重新导航已加载的网页。
      let delay: number = TIMING.WEBVIEW_LAYOUT_RECHECK_MS
      for (;;) {
        if (stale)
          return
        const bounds = await this.bounds()
        if (stale)
          return
        if (bounds.sizeLogical.width > 0 && bounds.sizeLogical.height > 0)
          return bounds
        await pause(delay)
        delay = Math.min(delay * 2, TIMING.WEBVIEW_RETRY_DELAY_MS)
      }
    }

    return this.enqueue(async () => {
      if (stale)
        return
      const view = new ChildWebviewProxy(`${this.prefix}-${platform.id}`, platform.url, proxy)
      await this.hide()
      if (stale)
        return
      if (reload) {
        await view.close()
        this.views.delete(platform.id)
      }
      const open = async (retry: boolean) => {
        const bounds = await measure()
        if (!bounds || stale)
          return
        await view.ensure(bounds, retry)
        this.views.set(platform.id, view)
        if (stale)
          return
        // 等待超时只代表加载慢。仍允许显示，联网失败由原生窗口单独判定。
        await Promise.race([view.waitForLoadFinished(), cancelled])
        const latest = await measure()
        if (!latest || stale)
          return
        await view.updateBounds(latest)
        if (stale)
          return
        await view.show()
        this.visible = view
        if (!stale && this.canFocus())
          await view.setFocus()
      }
      try {
        await open(false)
      }
      catch {
        if (stale)
          return
        await pause(TIMING.WEBVIEW_RETRY_DELAY_MS)
        if (!stale)
          await open(true)
      }
    })
  }

  resize() {
    return this.enqueue(async () => {
      if (!this.visible)
        return
      const bounds = await this.bounds()
      if (bounds.sizeLogical.width && bounds.sizeLogical.height)
        await this.visible.updateBounds(bounds)
    })
  }

  closeAll() {
    this.cancel?.()
    return this.enqueue(async () => {
      await Promise.all(Array.from(this.views.values(), view =>
        view.close().catch(error => logger.warn('Failed to close platform webview', error))))
      this.views.clear()
      this.visible = undefined
    })
  }
}
