import { createPaperOverride, displayKey } from '$lib/stores/note-display.svelte'
import { beforeEach, expect, it, vi } from 'vitest'

const { rows, save, get } = vi.hoisted(() => ({
  rows: new Map<string, number>(),
  save: vi.fn(),
  get: vi.fn(),
}))

vi.mock('$lib/utils/storage', () => {
  let tail = Promise.resolve()
  return {
    initStore: async () => ({
      get,
      save,
      set: (key: string, value: number) => rows.set(key, value),
      delete: (key: string) => rows.delete(key),
      onKeyChange: async () => () => {},
    }),
    withConfigWrite: (fn: () => Promise<void>) => {
      const next = tail.then(fn)
      tail = next.catch(() => {})
      return next
    },
  }
})
vi.mock('$lib/stores/app.svelte', () => ({ appState: { setError: vi.fn() } }))
vi.mock('$lib/utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }))
vi.mock('$lib/i18n', () => ({ i18n: { t: (key: string) => key } }))

beforeEach(() => {
  rows.clear()
  get.mockReset().mockImplementation((key: string) => rows.get(key))
  save.mockReset().mockResolvedValue(undefined)
})

it('keeps the last committed value after an unsuccessful write and allows another exit attempt', async () => {
  const paper = createPaperOverride()
  const key = displayKey('server#A', 'n')
  paper.connect(key)
  await vi.waitFor(() => expect(paper.ready).toBe(true))
  paper.save(15)
  paper.save(25)
  await paper.flush()
  expect(rows.get(key)).toBe(25)
  save.mockRejectedValueOnce(new Error('Disk unavailable'))
  paper.save(60)
  await expect(paper.flush()).rejects.toThrow('Disk unavailable')
  expect(paper.value).toBe(25)
  expect(rows.get(key)).toBe(25)
  await paper.flush()
  paper.save(null)
  await paper.flush()
  expect(rows.has(key)).toBe(false)
})

it('ignores a delayed read from an older account and keeps the override isolated', async () => {
  const paper = createPaperOverride()
  let finish!: (value: number) => void
  get.mockImplementationOnce(() => new Promise<number>((resolve) => {
    finish = resolve
  }))
  const stop = paper.connect(displayKey('server#A', 'one'))
  await vi.waitFor(() => expect(finish).toBeDefined())
  stop()
  const key = displayKey('server#B', 'one')
  rows.set(key, 35)
  paper.connect(key)
  await vi.waitFor(() => expect(paper.ready).toBe(true))
  finish(55)
  await Promise.resolve()
  expect(paper.value).toBe(35)
  expect(key).not.toBe(displayKey('server#A', 'one'))
  expect(key).not.toBe(displayKey(null, 'one'))
})
