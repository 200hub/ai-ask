import type { Model } from './engine'
import { ChildWebviewProxy } from '$lib/utils/childWebview'
import { BUILT_IN_AI_PLATFORMS, WEB_MODELS } from '$lib/utils/constants'
import { getDefaultChatTemplate } from '$lib/utils/injection-templates'
import { invoke } from '@tauri-apps/api/core'
import access from './access.js?raw'
import page from './page.js?raw'
import parser from './parser.js?raw'

interface Packet { delta?: string, done?: boolean, sent?: boolean, error?: string, reads?: number, end?: number }
const install = `(${page.replace('export function', 'function')})`
const decode = `(${parser.replace('export function', 'function')})`
const accessCheck = `(${access.replace('export function', 'function')})`

export class ModelPage {
  readonly key = crypto.randomUUID()
  readonly id: string
  private readonly view: ChildWebviewProxy
  private readonly origin: string
  private closed = false

  constructor(readonly model: Model, readonly proxy: string | null) {
    const site = BUILT_IN_AI_PLATFORMS.find(entry => entry.id === model)!
    this.origin = new URL(site.url).origin
    this.id = `web-model-${this.key}-${model}`
    this.view = new ChildWebviewProxy(this.id, model === 'doubao' ? `${this.origin}/chat/` : site.url, proxy)
  }

  async open() {
    // 子页保留完整的布局尺寸，放在客户区外，避免拦截应用输入。
    await this.view.ensure({
      positionLogical: { x: -1600, y: 0 },
      sizeLogical: { width: 1100, height: 760 },
      scaleFactor: 1,
    })
    if (this.closed) {
      await this.view.close()
      throw new Error('cancelled')
    }
    await this.view.show()
    if (!await this.view.waitForLoadFinished(WEB_MODELS.loadTimeout))
      throw new Error('timeout')
  }

  async hide() {
    await this.view.hide()
  }

  async show() {
    await this.view.show()
  }

  async close() {
    this.closed = true
    await this.view.close().catch(() => {})
  }

  async call(request: { action: 'start', prompt: string, resume: boolean } | { action: 'poll' }) {
    if (this.closed)
      throw new Error('cancelled')
    const start = request.action === 'start'
    const requestId = crypto.getRandomValues(new Uint32Array(1))[0]
    let init = ''
    if (start && !request.resume) {
      const { actions } = getDefaultChatTemplate(this.model)!
      if (!('selector' in actions[0]) || !('selector' in actions[1]))
        throw new Error('unavailable')
      const scope = { key: this.key, origin: this.origin, model: this.model, input: actions[0].selector, send: actions[1].selector }
      init = `${install}(${JSON.stringify(scope)},${decode},blocked);`
    }
    const script = `(async () => {
      const send = value => {
        const data = btoa(Array.from(new TextEncoder().encode(JSON.stringify(value)), b => String.fromCharCode(b)).join(''))
          .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
        location.href = data.length <= 1800
          ? 'https://injection.localhost/result?r=${requestId}&d=' + data
          : 'https://injection.localhost/error?r=${requestId}&m=size'
      }
      try {
        if (location.origin !== ${JSON.stringify(this.origin)})
          return send({ error: 'session' })
        const blocked = ${accessCheck};
        ${init}
        const execute = window[${JSON.stringify(this.key)}]
        send(execute ? await execute(${JSON.stringify(request)}) : { error: blocked() || 'session' })
      } catch { send({ error: 'unavailable' }) }
    })();`
    const run = (wait: number) => invoke<Packet>('run_selection_injection', {
      payload: { id: this.id, script },
      requestId,
      documentTimeoutMs: wait,
      timeoutMs: start ? 20000 : 5000,
    })
    // 仅在原生层确认文档尚未就绪、脚本未执行时再等一次。回包丢失时绝不重新点击发送。
    let packet: Packet
    try {
      packet = await run(start ? 5000 : 1000).catch((err: unknown) => {
        if (err !== 'WEBVIEW_READY_TIMEOUT' || this.closed)
          throw err
        return run(3000)
      })
    }
    catch (err) {
      if (this.closed)
        throw new Error('cancelled')
      if (err === 'EXTRACT_TIMEOUT')
        throw new Error('timeout')
      throw new Error('webview')
    }
    if (packet.error)
      throw new Error(packet.error)
    return packet
  }
}
