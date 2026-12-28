import { PlatformWebviews } from '$lib/utils/platform-webviews'
import { invoke } from '@tauri-apps/api/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

const ipc = vi.mocked(invoke)
const platform = { id: 'one', url: 'https://example.test' }
const bounds = {
  positionLogical: { x: 56, y: 44 },
  sizeLogical: { width: 840, height: 620 },
  scaleFactor: 1,
}
const calls = () => ipc.mock.calls.map(([command]) => command)

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  ipc.mockReset().mockResolvedValue(true)
})

afterEach(() => {
  vi.useRealTimers()
})

it('never hides the restored view when an older load finishes late', async () => {
  const pending = deferred<boolean>()
  const views = new PlatformWebviews(async () => bounds)
  ipc.mockResolvedValueOnce(undefined).mockReturnValueOnce(pending.promise)
  const first = views.activate(platform, null)
  await vi.waitFor(() => expect(calls()).toContain('wait_child_webview_ready'))
  const hide = views.deactivate()
  await views.activate(platform, null)
  pending.resolve(true)
  await Promise.all([first, hide])
  expect(calls().filter(name => /^(?:show|hide)_/.test(name))).toEqual(['show_child_webview'])
})

it('serializes a hide requested during native show and remeasures on restore', async () => {
  const pending = deferred<void>()
  const measure = vi.fn(async () => bounds)
  const views = new PlatformWebviews(measure)
  ipc.mockImplementation(async command => command === 'show_child_webview' ? pending.promise : true)
  const first = views.activate(platform, null)
  await vi.waitFor(() => expect(calls()).toContain('show_child_webview'))
  const hide = views.deactivate()
  pending.resolve()
  await Promise.all([first, hide])
  expect(calls().at(-1)).toBe('hide_child_webview')
  measure.mockResolvedValueOnce(bounds).mockResolvedValueOnce({ ...bounds, sizeLogical: { width: 910, height: 600 } })
  await views.activate(platform, null)
  expect(calls().slice(-3)).toEqual(['set_child_webview_bounds', 'show_child_webview', 'focus_child_webview'])
})

it('retries a transient creation failure once without closing the document', async () => {
  const views = new PlatformWebviews(async () => bounds)
  ipc.mockRejectedValueOnce(new Error('Native view busy'))
  await views.activate(platform, null)
  expect(calls()).toEqual([
    'ensure_child_webview',
    'ensure_child_webview',
    'wait_child_webview_ready',
    'show_child_webview',
    'focus_child_webview',
  ])
})

it('remeasures a temporarily empty viewport without reloading a finished page', async () => {
  const empty = { ...bounds, sizeLogical: { width: 0, height: 0 } }
  const measure = vi.fn(async () => bounds).mockResolvedValueOnce(bounds).mockResolvedValueOnce(empty)
  const views = new PlatformWebviews(measure)
  await views.activate(platform, null)
  expect(measure).toHaveBeenCalledTimes(3)
  expect(calls().filter(name => name === 'ensure_child_webview')).toHaveLength(1)
  expect(calls()).not.toContain('close_child_webview')
  expect(calls()).toContain('show_child_webview')
})

it('does not refresh a slow page when the load wait times out', async () => {
  ipc.mockImplementation(async command => command !== 'wait_child_webview_ready')
  const views = new PlatformWebviews(async () => bounds)
  await views.activate(platform, null)
  expect(calls()).toEqual(['ensure_child_webview', 'wait_child_webview_ready', 'show_child_webview', 'focus_child_webview'])
})

it('cancels a pending retry when switching to another platform', async () => {
  vi.useFakeTimers()
  ipc.mockRejectedValueOnce(new Error('Native view busy'))
  const views = new PlatformWebviews(async () => bounds)
  const first = views.activate(platform, null)
  await vi.advanceTimersByTimeAsync(0)
  expect(calls()).toEqual(['ensure_child_webview'])
  await views.activate({ ...platform, id: 'two' }, null)
  await first
  expect(vi.getTimerCount()).toBe(0)
  expect(calls().filter(name => name === 'ensure_child_webview')).toHaveLength(2)
  expect(ipc).toHaveBeenCalledWith('show_child_webview', { payload: { id: 'ai-chat-two' } })
})

it('recovers from a lost window during display and never closes an existing draft', async () => {
  const views = new PlatformWebviews(async () => bounds)
  let missing = true
  ipc.mockImplementation(async (command) => {
    if (command === 'show_child_webview' && missing) {
      missing = false
      throw new Error('Child webview not found')
    }
    return true
  })
  await views.activate(platform, null)
  expect(calls().filter(name => name === 'show_child_webview')).toHaveLength(2)
  expect(calls().filter(name => name === 'ensure_child_webview')).toHaveLength(2)
  expect(calls()).not.toContain('close_child_webview')
})

it('allows a manual reload after exhausting the single automatic retry', async () => {
  const views = new PlatformWebviews(async () => bounds)
  ipc.mockRejectedValueOnce(new Error('Missing native view'))
  ipc.mockRejectedValueOnce(new Error('Missing native view'))
  await expect(views.activate(platform, null)).rejects.toThrow('Missing native view')
  expect(calls()).toEqual(['ensure_child_webview', 'ensure_child_webview'])
  await views.activate(platform, null, true)
  expect(calls().slice(2)).toEqual([
    'close_child_webview',
    'ensure_child_webview',
    'wait_child_webview_ready',
    'show_child_webview',
    'focus_child_webview',
  ])
})
