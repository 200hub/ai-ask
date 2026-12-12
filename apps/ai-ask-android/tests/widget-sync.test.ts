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
    return dispose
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
