import { compileFunction } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import watch from '../gateway/watch.js?raw'

function observe() {
  class Request extends EventTarget {
    responseText = ''
    responseURL = 'https://chat.deepseek.com/api/v0/chat/completion'
    status = 200
    append(part: string) {
      this.responseText += part
      this.dispatchEvent(new Event('progress'))
    }
  }
  const open = vi.fn()
  Object.defineProperty(Request.prototype, 'open', { value: open, writable: true })
  const observed = vi.fn()
  const web = { fetch: vi.fn(), top: undefined as unknown, __aiAskWebModel: { receive: observed } }
  web.top = web
  compileFunction(watch, ['window', 'location', 'XMLHttpRequest'])(web, new URL('https://chat.deepseek.com'), Request)
  web.__aiAskWebModel.receive = observed
  const start = (url?: string) => {
    const xhr = new Request()
    Reflect.apply(Reflect.get(Request.prototype, 'open'), xhr, ['POST', url ?? xhr.responseURL])
    return xhr
  }
  return { web, start, observed }
}

describe('provider response observer', () => {
  it('preserves a surrogate pair split between XHR progress events and forwards the final bytes once', async () => {
    const { start, observed } = observe()
    const xhr = start()
    xhr.append('春\uD83C')
    const body = new Response(observed.mock.calls[0][0].body).text()
    xhr.append('\uDF37')
    xhr.responseText += '天'
    xhr.dispatchEvent(new Event('loadend'))
    expect(await body).toBe('春🌷天')
    expect(observed).toHaveBeenCalledOnce()
  })

  it('does not feed another origin or the previous turn into the current observer', () => {
    const { start, observed, web } = observe()
    start('https://example.org/api/v0/chat/completion').append('other')
    const xhr = start()
    const next = vi.fn()
    web.__aiAskWebModel.receive = next
    xhr.append('previous')
    expect(observed).not.toHaveBeenCalled()
    expect(next).not.toHaveBeenCalled()
  })

  it('stops the observation on cancellation without changing the original XHR', async () => {
    const { start, observed } = observe()
    const xhr = start()
    xhr.append('first')
    await observed.mock.calls[0][0].body.cancel()
    xhr.append('second')
    xhr.dispatchEvent(new Event('loadend'))
    expect(xhr.responseText).toBe('firstsecond')
    expect(observed).toHaveBeenCalledOnce()
  })
})
