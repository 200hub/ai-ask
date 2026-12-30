import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pageAccess } from '../gateway/access.js'
import { installPage } from '../gateway/page.js'
import { createParser } from '../gateway/parser.js'

interface Packet {
  error?: string
  sent?: boolean
  done?: boolean
  delta?: string
}

const key = '__testWebModel'
let receive: { receive: (response: Response) => Promise<void> }
let clicks: string[]

function mount(model: string) {
  installPage({ origin: location.origin, model, input: 'textarea', send: 'button', key }, createParser, pageAccess)
  return Reflect.get(window, key) as (request: { action: 'start' | 'poll', resume?: boolean, prompt?: string }) => Promise<Packet>
}

beforeEach(() => {
  vi.useFakeTimers()
  clicks = []
  document.body.innerHTML = '<textarea></textarea><button>Send</button>'
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(() => [new DOMRect()] as unknown as DOMRectList)
  receive = { receive: vi.fn() }
  vi.stubGlobal('__aiAskWebModel', receive)
  document.querySelector('button')!.onclick = () => {
    const area = document.querySelector('textarea')!
    clicks.push(area.value)
    area.value = ''
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, key)
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
})

describe('web model page boundary', () => {
  it.each([
    ['甲\n\n乙\n丙', true],
    ['甲乙丙', false],
    ['甲\n乙\n丙', false],
    ['甲\n\n乙\n丁', false],
  ] as const)('checks the exact Doubao paragraph boundaries before sending, case %#', async (rendered, matches) => {
    const input = document.createElement('div')
    input.setAttribute('contenteditable', 'true')
    document.querySelector('textarea')!.replaceWith(input)
    const send = vi.fn()
    document.querySelector('button')!.onclick = send
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => {
        for (const line of rendered.split('\n')) {
          const paragraph = document.createElement('p')
          paragraph.append(line || document.createElement('br'))
          input.append(paragraph)
        }
        return true
      },
    })
    try {
      const call = mount('doubao')
      const packet = call({ action: 'start', prompt: '甲\n\n乙\n丙' })
      await vi.advanceTimersByTimeAsync(3200)
      expect(await packet).toEqual(matches ? { sent: true } : { error: 'unavailable' })
      expect(send).toHaveBeenCalledTimes(matches ? 1 : 0)
    }
    finally {
      Reflect.deleteProperty(document, 'execCommand')
    }
  })

  const qianwen = '<div class="question-text-card">hi</div><div class="chat-answers-card-wrap"><div class="answer-common-card"><div class="qk-markdown">本轮结果</div></div></div>'

  it.each([
    [qianwen, '', '本轮结果'],
    [qianwen.replace('hi', 'other'), 'empty', ''],
    [qianwen.replace('answer-common-card', 'answer-common-card answer-receiving-card'), 'empty', ''],
    [qianwen + qianwen, 'empty', ''],
  ] as const)('recovers one confirmed Qianwen answer only, case %#', async (html, error, answer) => {
    document.body.insertAdjacentHTML('beforeend', qianwen.replace('本轮结果', '旧回复'))
    const call = mount('qianwen')
    const started = call({ action: 'start', prompt: 'hi' })
    await vi.advanceTimersByTimeAsync(1000)
    await started
    document.body.insertAdjacentHTML('beforeend', html)
    await receive.receive(new Response('data: [DONE]\n\n'))
    await vi.advanceTimersByTimeAsync(5500)
    const packet = await call({ action: 'poll' })
    expect(packet).toMatchObject(error ? { error } : { delta: answer, done: true })
    expect(clicks).toEqual(['hi'])
  })

  it('does not substitute a rendered message when the site asks for verification', async () => {
    const call = mount('qianwen')
    const started = call({ action: 'start', prompt: 'hi' })
    await vi.advanceTimersByTimeAsync(1000)
    await started
    document.body.insertAdjacentHTML('beforeend', qianwen)
    await receive.receive(new Response('{"ret":["FAIL_SYS_USER_VALIDATE"],"data":{"url":"https://example.invalid/"}}'))
    expect(await call({ action: 'poll' })).toEqual({ error: 'challenge' })
    expect(clicks).toEqual(['hi'])
  })

  const rendered = '<div class="ds-message">hi</div><div><div class="ds-message"><div class="ds-markdown">完整回复</div></div><div class="_0a3d93b"></div></div>'

  it('recovers only the new completed DeepSeek turn when the response format changes', async () => {
    document.body.insertAdjacentHTML('beforeend', rendered.replace('完整回复', '以前的回复'))
    const call = mount('deepseek')
    const start = call({ action: 'start', prompt: 'hi' })
    await vi.advanceTimersByTimeAsync(800)
    expect(await start).toEqual({ sent: true })
    document.body.insertAdjacentHTML('beforeend', rendered)
    await receive.receive(new Response('data: invalid\n\n'))
    expect(await call({ action: 'poll' })).toMatchObject({ delta: '完整回复', done: true })
    expect(clicks).toEqual(['hi'])
  })

  it.each([
    ['', 200, 'format'],
    [rendered.replace('hi', 'other'), 200, 'format'],
    [rendered.replace('_0a3d93b', 'busy'), 200, 'format'],
    [rendered.replace('ds-markdown', 'ds-markdown thinking'), 200, 'format'],
    [rendered, 401, 'login'],
    [rendered, 429, 'limit'],
    [rendered, 503, 'provider'],
  ] as const)('never uses stale or unconfirmed text for %s with HTTP %i', async (html, status, error) => {
    document.body.insertAdjacentHTML('beforeend', rendered)
    const call = mount('deepseek')
    const start = call({ action: 'start', prompt: 'hi' })
    await vi.advanceTimersByTimeAsync(800)
    await start
    document.body.insertAdjacentHTML('beforeend', html)
    await receive.receive(new Response('data: invalid\n\n', { status }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(await call({ action: 'poll' })).toEqual({ error })
    expect(clicks).toEqual(['hi'])
  })

  it('delivers available text before reporting a broken stream without completing the turn', async () => {
    const call = mount('deepseek')
    const start = call({ action: 'start', prompt: 'hi' })
    await vi.advanceTimersByTimeAsync(800)
    await start
    await receive.receive(new Response('data: {"v":"开头"}\n\ndata: bad\n\n'))
    expect(await call({ action: 'poll' })).toMatchObject({ delta: '开头', done: false })
    expect(await call({ action: 'poll' })).toEqual({ error: 'format' })
  })

  it.each([
    ['deepseek', 'data: {"v":"第一段"}\n\n', 'data: {"v":"第二段"}\n\n'],
    ['qianwen', 'data: {"data":{"messages":[{"content":"第一段"}]}}\n\n', 'data: {"data":{"messages":[{"content":"第一段第二段"}]}}\n\n'],
    ['doubao', 'event: CHUNK_DELTA\ndata: {"text":"第一段"}\n\n', 'event: CHUNK_DELTA\ndata: {"text":"第二段"}\n\n'],
  ])('delivers the first %s text before the second is available', async (model, first, second) => {
    const call = mount(model)
    const start = call({ action: 'start', prompt: '首问' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(await start).toEqual({ sent: true })
    const encoder = new TextEncoder()
    let upstream!: ReadableStreamDefaultController
    const response = new Response(new ReadableStream({
      start(controller) {
        upstream = controller
      },
    }))
    const done = receive.receive(response)
    const bytes = encoder.encode(first)
    // 故意从一个汉字中间切开。
    const index = bytes.findIndex(n => n >= 128) + 1
    upstream.enqueue(bytes.slice(0, index))
    upstream.enqueue(bytes.slice(index))
    const reading = call({ action: 'poll' })
    await vi.advanceTimersByTimeAsync(100)
    expect(await reading).toMatchObject({ delta: '第一段', done: false })
    upstream.enqueue(encoder.encode(second))
    upstream.close()
    await done
    history.replaceState(null, '', '/chat/s/one')
    expect(await call({ action: 'poll' })).toMatchObject({ delta: '第二段', done: true })
    const next = call({ action: 'start', resume: true, prompt: '追问' })
    await vi.advanceTimersByTimeAsync(200)
    expect(await next).toEqual({ sent: true })
    expect(clicks).toEqual(['首问', '追问'])
  })

  it('does not overwrite drafts or start a stale session', async () => {
    const call = mount('deepseek')
    document.querySelector('textarea')!.value = 'draft'
    const first = call({ action: 'start', prompt: 'ignored' })
    await vi.advanceTimersByTimeAsync(800)
    expect(await first).toEqual({ error: 'draft' })
    history.replaceState(null, '', '/chat/s/other')
    expect(await call({ action: 'start', resume: true, prompt: 'ignored' })).toEqual({ error: 'session' })
    expect(document.querySelector('textarea')!.value).toBe('draft')
    expect(clicks).toHaveLength(0)
  })

  it('stops when a challenge is shown', async () => {
    const call = mount('qianwen')
    document.body.append(Object.assign(document.createElement('div'), { id: 'captcha' }))
    const first = call({ action: 'start', prompt: 'ignored' })
    await vi.advanceTimersByTimeAsync(800)
    expect(await first).toEqual({ error: 'challenge' })
    expect(clicks).toHaveLength(0)
  })

  it.each(['/sign_in?redirect=/', '/login/', '/sign-in'])('identifies %s before the login form mounts', async (route) => {
    history.replaceState(null, '', route)
    const call = mount('deepseek')
    expect(await call({ action: 'start', prompt: 'hi' })).toEqual({ error: 'login' })
    expect(await call({ action: 'start', prompt: 'hi', resume: true })).toEqual({ error: 'login' })
    expect(document.querySelector('textarea')!.value).toBe('')
    expect(clicks).toHaveLength(0)
  })

  it('never writes a prompt if the provider navigates during startup', async () => {
    const call = mount('deepseek')
    const start = call({ action: 'start', prompt: 'hi' })
    history.replaceState(null, '', '/chat/s/other')
    await vi.advanceTimersByTimeAsync(800)
    expect(await start).toEqual({ error: 'session' })
    expect(document.querySelector('textarea')!.value).toBe('')
    expect(clicks).toHaveLength(0)
  })

  it('recognizes verification on a sign-in page without submitting', async () => {
    history.replaceState(null, '', '/sign_in')
    document.body.append(Object.assign(document.createElement('div'), { id: 'captcha' }))
    const call = mount('deepseek')
    expect(await call({ action: 'start', prompt: 'hi' })).toEqual({ error: 'challenge' })
    expect(clicks).toHaveLength(0)
  })
})
