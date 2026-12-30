import { beforeEach, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('$lib/i18n', () => ({ i18n: { t: (key: string) => key } }))
vi.mock('$lib/stores/desktop-notes.svelte', () => ({
  desktopNotesStore: {
    withOwner: (_owner: unknown, work: () => Promise<unknown>) => work(),
    flushPersistPublic: () => Promise.resolve(),
  },
}))

const report = { conflicts: [], changed: false, blocked: false, root: 'local' }

function pauseScan() {
  let resolve!: (value: typeof report) => void
  const promise = new Promise<typeof report>((finish) => {
    resolve = finish
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.resetModules()
  invoke.mockReset().mockResolvedValue(report)
})

it('preserves a manual check and distinct restore requests during a scan', async () => {
  const { knowledge } = await import('$lib/stores/knowledge.svelte')
  knowledge.ownerChanged(null)
  await vi.waitFor(() => expect(knowledge.busy).toBe(false))
  const gate = pauseScan()
  invoke.mockClear().mockReturnValueOnce(gate.promise)
  const scan = knowledge.refresh()
  const manual = knowledge.refresh(true)
  const restore = knowledge.refresh(true, undefined, 'missing')
  const root = knowledge.refresh(true, 'D:/Notes')
  gate.resolve(report)
  await expect(Promise.all([scan, manual, restore, root])).resolves.toEqual([true, true, true, true])
  expect(invoke.mock.calls.map(([, args]) => [args.force, args.restore, args.root])).toEqual([
    [false, undefined, undefined],
    [true, undefined, undefined],
    [true, 'missing', undefined],
    [true, undefined, 'D:/Notes'],
  ])
})

it('does not move queued file operations into a different account', async () => {
  const { knowledge } = await import('$lib/stores/knowledge.svelte')
  const gate = pauseScan()
  invoke.mockReturnValueOnce(gate.promise)
  knowledge.ownerChanged('first')
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce())
  const pending = knowledge.refresh(true, undefined, 'old')
  knowledge.ownerChanged('second')
  gate.resolve(report)
  await expect(pending).resolves.toBe(false)
  await vi.waitFor(() => expect(knowledge.busy).toBe(false))
  expect(invoke.mock.calls.map(([, args]) => [args.owner, args.force, args.restore])).toEqual([
    ['first', true, undefined],
    ['second', true, undefined],
  ])
})
