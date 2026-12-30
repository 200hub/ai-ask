import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalApi } from '../gateway/api'

const mocks = vi.hoisted(() => ({
  config: { gatewayEnabled: true },
  invoke: vi.fn(),
  chat: vi.fn(),
  resetClient: vi.fn(),
}))

vi.mock('$lib/stores/config.svelte', () => ({ configStore: { config: mocks.config } }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, Channel: class {} }))
vi.mock('../gateway/engine', () => ({ chat: mocks.chat, resetClient: mocks.resetClient }))

describe('local API lifecycle', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.config.gatewayEnabled = true
  })

  it('never starts a listener without explicit opt-in', async () => {
    mocks.config.gatewayEnabled = false
    await expect(new LocalApi().enable(17653)).rejects.toThrow('cancelled')
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  it('ignores late events and waits for a pending start before closing the listener', async () => {
    const api = new LocalApi()
    let finish!: () => void
    mocks.invoke.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve({ key: 'fixture', port: 17653 })
    }))
    const opening = api.enable(17653)
    const { events } = mocks.invoke.mock.calls[0]![1]
    const closing = api.disable()
    events.onmessage({ kind: 'request', id: 'late', model: 'deepseek', messages: [] })
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    finish()
    await expect(opening).rejects.toThrow('cancelled')
    await closing
    expect(mocks.invoke).toHaveBeenLastCalledWith('gateway_stop')
  })

  it('aborts active jobs and ignores a request arriving after the switch turns off', async () => {
    const api = new LocalApi()
    mocks.invoke.mockResolvedValueOnce({ key: 'fixture', port: 17653 })
    await api.enable(17653)
    const { events } = mocks.invoke.mock.calls[0]![1]
    const job = { kind: 'request', id: 'first', model: 'deepseek', messages: [] }
    mocks.chat.mockImplementationOnce((_client, _model, _messages, signal: AbortSignal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')))))
    events.onmessage(job)
    mocks.config.gatewayEnabled = false
    events.onmessage({ ...job, id: 'late' })
    await api.disable()
    expect(mocks.chat).toHaveBeenCalledTimes(1)
    expect(mocks.chat.mock.calls[0]![3].aborted).toBe(true)
    expect(mocks.resetClient).toHaveBeenCalledWith('api')
    expect(mocks.invoke.mock.calls.map(args => args[0])).toEqual(['gateway_start', 'gateway_stop'])
  })
})
