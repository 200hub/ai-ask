import type { Message } from '../gateway/turn'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chat, resetClient } from '../gateway/engine'
import { WEB_MODELS } from '../utils/constants'

const hooks = vi.hoisted(() => ({
  open: vi.fn(),
  close: vi.fn(),
  show: vi.fn(),
  start: vi.fn(),
}))

vi.mock('$lib/stores/config.svelte', () => ({ configStore: { config: { proxy: null } } }))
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
      return { done: true, delta: 'ok' }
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
  })
  afterEach(() => {
    resetClient('app')
    resetClient('api')
    vi.useRealTimers()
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
})
