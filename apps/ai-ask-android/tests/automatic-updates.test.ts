import { beforeEach, expect, it, vi } from 'vitest'
import { AndroidUpdate } from '../src/lib/android-update.svelte'

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  status: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
}))
vi.mock('../src/lib/updates', () => ({
  installedVersion: async () => ({ version: '1.0.0', build: '1' }),
  checkForUpdate: mocks.check,
}))
vi.mock('../src/lib/native', () => ({ AppUpdates: mocks }))
vi.mock('@h-ai/capacitor', () => ({ capacitor: { isNative: () => true } }))
vi.mock('ai-ask-shared/i18n', () => ({ i18n: { t: (key: string) => key, format: () => 'AI Ask 1.0.1' } }))
vi.mock('ai-ask-shared/logger', () => ({ logger: { warn: vi.fn() } }))

const candidate = { version: '1.0.1', size: 1024, sha256: 'b'.repeat(64), url: 'https://github.com/example' }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.status.mockResolvedValue({ enabled: true })
  mocks.check.mockResolvedValue(candidate)
  mocks.install.mockResolvedValue({ permission: false })
})

it('shares automatic and manual checks, prompts only after verification and never installs on resume', async () => {
  const updates = new AndroidUpdate()
  await Promise.all([updates.refresh(), updates.refresh(true)])
  expect(mocks.download).toHaveBeenCalledTimes(1)
  expect(mocks.download).toHaveBeenCalledWith(expect.objectContaining({ title: 'general.autoUpdate', version: candidate.version }))
  expect(mocks.download.mock.calls[0][0]).not.toHaveProperty('url')
  expect(updates.pending).toBe('1.0.1')
  expect(updates.ready).toBe('')
  mocks.status.mockResolvedValueOnce({ enabled: true, pending: '1.0.1' })
  await updates.refresh()
  await updates.install()
  expect(mocks.install).not.toHaveBeenCalled()
  mocks.status.mockResolvedValue({ enabled: true, ready: '1.0.1' })
  await updates.refresh()
  expect(updates.ready).toBe('1.0.1')
  expect(mocks.install).not.toHaveBeenCalled()
  expect(mocks.download).toHaveBeenCalledTimes(1)
  mocks.install.mockResolvedValueOnce({ permission: true })
  await updates.install()
  expect(updates.permission).toBe(true)
  await updates.refresh()
  expect(mocks.install).toHaveBeenCalledTimes(1)
  await updates.install()
  expect(mocks.install).toHaveBeenLastCalledWith({ version: '1.0.1' })
  expect(updates.permission).toBe(false)
})

it('recovers a cached package offline and allows deferring without downloading again', async () => {
  const updates = new AndroidUpdate()
  mocks.status.mockResolvedValue({ enabled: true, ready: '1.0.1' })
  mocks.check.mockRejectedValueOnce(new Error('offline'))
  await updates.refresh()
  await updates.refresh(true)
  expect(updates.error).toBe('update.checkFailed')
  expect(updates.ready).toBe('1.0.1')
  updates.dismiss()
  await updates.refresh()
  expect(updates.prompt).toBe(false)
  expect(mocks.download).not.toHaveBeenCalled()
  await updates.install()
  expect(mocks.install).toHaveBeenCalledTimes(1)
})

it('does not offer a failed download and permits an immediate manual retry', async () => {
  const updates = new AndroidUpdate()
  await updates.refresh()
  await updates.refresh()
  expect(updates.error).toBe('android.update.downloadFailed')
  expect(updates.ready).toBe('')
  await updates.refresh()
  expect(mocks.download).toHaveBeenCalledTimes(1)
  await updates.refresh(true)
  expect(mocks.download).toHaveBeenCalledTimes(2)
})

it('does not hold an already verified package behind an offline check after restart', async () => {
  const updates = new AndroidUpdate()
  mocks.status.mockResolvedValue({ enabled: true, ready: '1.0.1' })
  await updates.refresh()
  expect(mocks.check).not.toHaveBeenCalled()
  expect(updates.prompt).toBe(true)
  mocks.check.mockResolvedValue({ ...candidate, version: '1.0.2' })
  await updates.refresh(true)
  expect(updates.pending).toBe('1.0.2')
})

it('does not automatically check debug builds and preserves manual browser downloads', async () => {
  const updates = new AndroidUpdate()
  mocks.status.mockResolvedValue({ enabled: false })
  await updates.refresh()
  expect(mocks.check).not.toHaveBeenCalled()
  await updates.refresh(true)
  expect(updates.browserUpdate).toEqual(candidate)
  expect(mocks.download).not.toHaveBeenCalled()
})

it('throttles foreground checks after a current response and never downloads the same version', async () => {
  const updates = new AndroidUpdate()
  mocks.check.mockResolvedValue(null)
  await updates.refresh()
  await updates.refresh()
  expect(mocks.check).toHaveBeenCalledTimes(1)
  expect(updates.current).toBe(true)
  await updates.refresh(true)
  expect(mocks.check).toHaveBeenCalledTimes(2)
  expect(mocks.download).not.toHaveBeenCalled()
})
