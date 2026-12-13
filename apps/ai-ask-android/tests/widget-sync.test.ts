import { watchSyncChanges } from 'ai-ask-shared/sync-watch'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('wakes a throttled background timer, keeps the realtime interval and ignores ticks after sign-out', () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('navigator', { onLine: true })
  const refresh = vi.fn()
  const dispose = vi.fn()
  let wake!: () => void
  let signal!: () => void
  let connection!: (state: boolean) => void
  const stop = watchSyncChanges(refresh, (change, state) => {
    signal = change
    connection = state
    return () => {}
  }, (callback) => {
    wake = callback
    return { schedule: vi.fn(), stop: dispose }
  })
  // 只移动系统时钟，模拟网页定时器被冻结时收到原生服务通知。
  const elapse = (ms: number) => {
    vi.setSystemTime(Date.now() + ms)
    wake()
  }
  elapse(5000)
  expect(refresh).toHaveBeenCalledTimes(1)
  wake()
  expect(refresh).toHaveBeenCalledTimes(1)
  connection(true)
  elapse(5000)
  expect(refresh).toHaveBeenCalledTimes(1)
  signal()
  signal()
  elapse(5000)
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(refresh).toHaveBeenLastCalledWith(true)
  elapse(60_000)
  expect(refresh).toHaveBeenCalledTimes(3)
  connection(false)
  elapse(5000)
  expect(refresh).toHaveBeenCalledTimes(4)
  stop()
  expect(dispose).toHaveBeenCalledOnce()
  elapse(5000)
  vi.advanceTimersByTime(60_000)
  expect(refresh).toHaveBeenCalledTimes(4)
})

it('uses one background minute without a channel and five with realtime, then catches up once on resume', () => {
  vi.useFakeTimers()
  const doc = Object.assign(new EventTarget(), { hidden: true })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', doc)
  vi.stubGlobal('navigator', { onLine: true })
  const refresh = vi.fn()
  const schedule = vi.fn()
  let connected!: (value: boolean) => void
  const stop = watchSyncChanges(refresh, (_, state) => {
    connected = state
    return vi.fn()
  }, () => ({ schedule, stop: vi.fn() }))
  vi.advanceTimersByTime(59_999)
  expect(refresh).not.toHaveBeenCalled()
  expect(schedule).toHaveBeenLastCalledWith(60_000)
  vi.advanceTimersByTime(1)
  expect(refresh).toHaveBeenCalledOnce()
  connected(true)
  expect(schedule).toHaveBeenLastCalledWith(300_000)
  vi.advanceTimersByTime(299_999)
  expect(refresh).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1)
  expect(refresh).toHaveBeenCalledTimes(2)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  expect(refresh).toHaveBeenCalledTimes(3)
  expect(schedule).toHaveBeenLastCalledWith(0)
  stop()
})

it('cancels pending changes offline and ignores late callbacks from the previous subscription', () => {
  vi.useFakeTimers()
  const network = { onLine: true }
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('navigator', network)
  const refresh = vi.fn()
  const dispose = vi.fn()
  const subscribe = vi.fn((_change: () => void, _state: (value: boolean) => void) => dispose)
  const stop = watchSyncChanges(refresh, subscribe)
  const [signal, state] = subscribe.mock.calls[0]
  signal()
  network.onLine = false
  window.dispatchEvent(new Event('offline'))
  vi.advanceTimersByTime(60_000)
  expect(refresh).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  network.onLine = true
  window.dispatchEvent(new Event('online'))
  window.dispatchEvent(new Event('focus'))
  state(true)
  signal()
  vi.advanceTimersByTime(100)
  expect(subscribe).toHaveBeenCalledTimes(2)
  expect(refresh).toHaveBeenCalledExactlyOnceWith(true)
  vi.advanceTimersByTime(4900)
  expect(refresh).toHaveBeenCalledTimes(2)
  stop()
  expect(vi.getTimerCount()).toBe(0)
})
