import type { Message } from '../gateway/turn'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chat, resetClient } from '../gateway/engine'
import { WEB_MODELS } from '../utils/constants'

const hooks = vi.hoisted(() => ({
  config: { proxy: null, gatewayEnabled: true },
  open: vi.fn(),
  close: vi.fn(),
  show: vi.fn(),
  start: vi.fn(),
  poll: vi.fn(),
}))

vi.mock('$lib/stores/config.svelte', () => ({ configStore: { config: hooks.config } }))
vi.mock('../gateway/transport', () => ({
  ModelPage: class {
    proxy = null
    open = hooks.open
    show = hooks.show
    close = hooks.close
    async hide() {}
    async call(input: { action: string }) {
      if (input.action === 'start') {
        hooks.start(input)
        return { sent: true }
      }
      return hooks.poll() ?? { done: true, delta: 'ok' }
    }
  },
}))

const first: Message[] = [{ role: 'user', content: 'first' }]
const second: Message[] = [...first, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'next' }]
function request(client: 'app' | 'api', messages: Message[]) {
  return chat(client, 'deepseek', messages, new AbortController().signal, vi.fn())
}

describe('gateway resource management', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    hooks.config.gatewayEnabled = true
  })
  afterEach(() => {
    resetClient('app')
    resetClient('api')
    vi.useRealTimers()
  })

  it('blocks both callers before opening a model page when unified chat is disabled', async () => {
    hooks.config.gatewayEnabled = false
    await expect(request('app', first)).rejects.toThrow('cancelled')
    await expect(request('api', first)).rejects.toThrow('cancelled')
    expect(hooks.open).not.toHaveBeenCalled()
  })

  it('reuses a warm conversation, isolates API from UI and frees idle pages', async () => {
    await request('app', first)
    await request('app', second)
    expect(hooks.open).toHaveBeenCalledTimes(1)
    expect(hooks.start).toHaveBeenLastCalledWith({ action: 'start', resume: true, prompt: 'next' })
    await request('api', second)
    expect(hooks.open).toHaveBeenCalledTimes(2)
    expect(hooks.start).toHaveBeenLastCalledWith(expect.objectContaining({ resume: false }))
    resetClient('api')
    expect(hooks.close).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(WEB_MODELS.idleMs)
    expect(hooks.close).toHaveBeenCalledTimes(2)
    await request('app', second)
    expect(hooks.open).toHaveBeenCalledTimes(3)
  })

  it('rejects overlapping turns without disturbing the first request', async () => {
    const pending = request('app', first)
    await expect(request('api', first)).rejects.toThrow('busy')
    await expect(pending).resolves.toBe('ok')
    expect(hooks.start).toHaveBeenCalledTimes(1)
  })

  it('drops the page and releases the model on cancellation', async () => {
    const controller = new AbortController()
    const pending = chat('app', 'deepseek', first, controller.signal, () => controller.abort())
    await expect(pending).rejects.toThrow('cancelled')
    expect(hooks.close).toHaveBeenCalledTimes(1)
    await expect(request('api', first)).resolves.toBe('ok')
  })

  it('releases a cancelled stream before the native poll returns and isolates late callbacks', async () => {
    let release!: () => void
    hooks.poll.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ done: true, delta: 'late' })
    }))
    const controller = new AbortController()
    const delivered = vi.fn()
    const old = chat('api', 'deepseek', first, controller.signal, delivered).catch(error => error.message)
    await vi.advanceTimersByTimeAsync(1)
    expect(hooks.poll).toHaveBeenCalledOnce()
    controller.abort()
    await vi.advanceTimersByTimeAsync(1)
    try {
      await expect(request('api', first)).resolves.toBe('ok')
    }
    finally {
      release()
    }
    expect(await old).toBe('cancelled')
    await vi.advanceTimersByTimeAsync(1)
    expect(delivered).not.toHaveBeenCalled()
    expect(hooks.close).toHaveBeenCalledOnce()
    await expect(request('api', second)).resolves.toBe('ok')
    expect(hooks.start).toHaveBeenLastCalledWith({ action: 'start', resume: true, prompt: 'next' })
  })

  it('keeps the replacement exclusive after an earlier page times out', async () => {
    let fail!: () => void
    let complete!: () => void
    hooks.poll.mockImplementationOnce(() => new Promise((_, reject) => {
      fail = () => reject(new Error('timeout'))
    }))
    hooks.poll.mockImplementationOnce(() => new Promise((resolve) => {
      complete = () => resolve({ done: true, delta: 'ok' })
    }))
    const controller = new AbortController()
    const firstCall = chat('api', 'deepseek', first, controller.signal, vi.fn()).catch(error => error.message)
    await vi.advanceTimersByTimeAsync(1)
    controller.abort()
    const replacement = request('api', first)
    await vi.advanceTimersByTimeAsync(1)
    fail()
    expect(await firstCall).toBe('cancelled')
    await expect(request('app', first)).rejects.toThrow('busy')
    complete()
    await expect(replacement).resolves.toBe('ok')
    expect(hooks.close).toHaveBeenCalledOnce()
  })
})
