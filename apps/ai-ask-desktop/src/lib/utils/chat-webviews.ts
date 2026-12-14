import type { AIPlatform } from '$lib/types/platform'
import type { ChildWebviewBounds } from './childWebview'
import { ChildWebviewProxy } from './childWebview'
import { logger } from './logger'

type Platform = Pick<AIPlatform, 'id' | 'url'>

/** 原生窗口的显示、隐藏和销毁串行执行。新请求可打断网页加载等待。 */
export class ChatWebviews {
  private readonly views = new Map<string, ChildWebviewProxy>()
  private queue = Promise.resolve()
  private cancel?: () => void
  private visible?: ChildWebviewProxy

  constructor(private readonly bounds: () => Promise<ChildWebviewBounds>) {}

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

  activate(platform: Platform, proxy: string | null, reload = false) {
    this.cancel?.()
    let stale = false
    const cancelled = new Promise<void>((resolve) => {
      this.cancel = () => {
        stale = true
        resolve()
      }
    })
    return this.enqueue(async () => {
      if (stale)
        return
      await this.hide()
      const view = new ChildWebviewProxy(`ai-chat-${platform.id}`, platform.url, proxy)
      if (reload) {
        await view.close()
        this.views.delete(platform.id)
      }
      const bounds = await this.bounds()
      if (stale)
        return
      // ensure 会复用同一原生实例，并校正预加载位置、代理和目标地址。
      await view.ensure(bounds)
      this.views.set(platform.id, view)
      if (stale)
        return
      await Promise.race([view.waitForLoadFinished(), cancelled])
      if (stale)
        return
      const latest = await this.bounds()
      if (stale)
        return
      if (!latest.sizeLogical.width || !latest.sizeLogical.height)
        throw new Error('Empty chat viewport')
      await view.updateBounds(latest)
      if (stale)
        return
      await view.show()
      this.visible = view
      if (!stale)
        await view.setFocus()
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
        view.close().catch(error => logger.warn('Failed to close chat webview', error))))
      this.views.clear()
      this.visible = undefined
    })
  }
}
