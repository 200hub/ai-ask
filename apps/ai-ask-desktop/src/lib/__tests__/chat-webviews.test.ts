import { ChatWebviews } from '$lib/utils/chat-webviews'
import { invoke } from '@tauri-apps/api/core'
import { beforeEach, expect, it, vi } from 'vitest'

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

it('never hides the restored view when an older load finishes late', async () => {
  const pending = deferred<boolean>()
  const views = new ChatWebviews(async () => bounds)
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
  const views = new ChatWebviews(measure)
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

it('recreates the selected platform after an initial create failure', async () => {
  const views = new ChatWebviews(async () => bounds)
  ipc.mockRejectedValueOnce(new Error('Missing native view'))
  await expect(views.activate(platform, null)).rejects.toThrow('Missing native view')
  await views.activate(platform, null, true)
  expect(calls().slice(1)).toEqual([
    'close_child_webview',
    'ensure_child_webview',
    'wait_child_webview_ready',
    'show_child_webview',
    'focus_child_webview',
  ])
})
