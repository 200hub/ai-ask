import { CapacitorHttp } from '@capacitor/core'
import { capacitor } from '@h-ai/capacitor'
import { afterEach, expect, it, vi } from 'vitest'
import { checkForUpdate, installedVersion } from '../src/lib/updates'

const apk = {
  name: 'ai-ask-android-0.0.1-beta.10.apk',
  state: 'uploaded',
  size: 1024,
  digest: `sha256:${'a'.repeat(64)}`,
  browser_download_url: 'https://github.com/200hub/ai-ask/releases/download/v0.0.1-beta.10/ai-ask-android-0.0.1-beta.10.apk',
}
const release = { tag_name: 'v0.0.1-beta.10', draft: false, prerelease: false, assets: [apk] }
const get = vi.hoisted(() => vi.fn())
const getAppVersion = vi.hoisted(() => vi.fn())
vi.mock('@capacitor/core', () => ({ CapacitorHttp: { get } }))
vi.mock('@h-ai/capacitor', () => ({ capacitor: { isNative: () => true, device: { getAppVersion } } }))

afterEach(() => vi.resetAllMocks())

it('reads the installed APK without contacting GitHub or substituting the workspace version on failure', async () => {
  const data = { version: '0.0.1-beta.9', build: '7' }
  getAppVersion.mockResolvedValueOnce({ success: true, data }).mockResolvedValueOnce({ success: false, error: { code: 123 } })
  await expect(installedVersion()).resolves.toEqual(data)
  await expect(installedVersion()).rejects.toThrow()
  expect(capacitor.device.getAppVersion).toHaveBeenCalledTimes(2)
  expect(CapacitorHttp.get).not.toHaveBeenCalled()
})

it('uses the public release and compares beta numbers numerically before offering the matching APK', async () => {
  get.mockResolvedValue({ status: 200, data: release })
  await expect(checkForUpdate('0.0.1-beta.9')).resolves.toMatchObject({ version: '0.0.1-beta.10', url: apk.browser_download_url, size: 1024, sha256: 'a'.repeat(64) })
  expect(get).toHaveBeenCalledTimes(1)
  expect(get).toHaveBeenCalledWith(expect.objectContaining({
    url: 'https://api.github.com/repos/200hub/ai-ask/releases/latest',
    disableRedirects: true,
    headers: { Accept: 'application/vnd.github+json' },
  }))
})

it('encodes build metadata like the release workflow when upgrading from a beta to a stable version', async () => {
  const version = '0.0.1+android.2'
  const url = 'https://github.com/200hub/ai-ask/releases/download/v0.0.1%2Bandroid.2/ai-ask-android-0.0.1%2Bandroid.2.apk'
  const asset = { ...apk, name: `ai-ask-android-${version}.apk`, browser_download_url: url }
  get.mockResolvedValue({ status: 200, data: { ...release, tag_name: `v${version}`, assets: [asset] } })
  await expect(checkForUpdate('0.0.1-beta.10')).resolves.toMatchObject({ version, url })
})

it.each(['0.0.1-beta.10', '0.0.1-beta.10+local', '0.0.1-beta.11', '0.0.1', '1.0.0'])('never offers a reinstall or downgrade from %s', async (version) => {
  get.mockResolvedValue({ status: 200, data: release })
  await expect(checkForUpdate(version)).resolves.toBeNull()
})

it.each([
  null,
  {},
  { ...release, draft: true },
  { ...release, prerelease: true },
  { ...release, tag_name: 'desktop-updates' },
  { ...release, tag_name: 'v0.0.1-beta.010' },
  { ...release, assets: [] },
  { ...release, assets: [null] },
  { ...release, assets: [{ ...apk, name: 'other.apk' }] },
  { ...release, assets: [{ ...apk, state: 'starter' }] },
  { ...release, assets: [{ ...apk, size: 0 }] },
  { ...release, assets: [{ ...apk, digest: 'sha256:bad' }] },
  { ...release, assets: [{ ...apk, size: 1024 ** 3 }] },
  { ...release, assets: [{ ...apk, browser_download_url: apk.browser_download_url.replace('github.com', 'github.com.example.org') }] },
  { ...release, assets: [{ ...apk, browser_download_url: apk.browser_download_url.replace('beta.10', 'beta.9') }] },
])('rejects invalid releases and unusable or foreign APKs (%#)', async (data) => {
  get.mockResolvedValue({ status: 200, data })
  await expect(checkForUpdate('0.0.1-beta.9')).rejects.toThrow()
})

it('does not report network and HTTP failures as up to date, and allows retry', async () => {
  get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 403, data: release }).mockResolvedValueOnce({ status: 200, data: release })
  await expect(checkForUpdate('0.0.1-beta.9')).rejects.toThrow()
  await expect(checkForUpdate('0.0.1-beta.9')).resolves.toMatchObject({ version: '0.0.1-beta.10' })
})

it('falls back once for a broken GitHub response and still requires the canonical asset', async () => {
  get.mockResolvedValueOnce({ status: 200, data: '<html>' }).mockResolvedValueOnce({ status: 200, data: release })
  await expect(checkForUpdate('0.0.1-beta.9')).resolves.toMatchObject({ url: apk.browser_download_url })
  expect(get.mock.calls.map(([request]) => request.url)).toEqual([
    'https://api.github.com/repos/200hub/ai-ask/releases/latest',
    'https://gh-proxy.com/https://api.github.com/repos/200hub/ai-ask/releases/latest',
  ])
})

it('bounds the whole primary request even if it never settles', async () => {
  vi.useFakeTimers()
  try {
    get.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ status: 200, data: release })
    const pending = checkForUpdate('0.0.1-beta.9')
    await vi.advanceTimersByTimeAsync(6000)
    expect(get).toHaveBeenCalledTimes(2)
    await expect(pending).resolves.toMatchObject({ version: '0.0.1-beta.10' })
  }
  finally { vi.useRealTimers() }
})
