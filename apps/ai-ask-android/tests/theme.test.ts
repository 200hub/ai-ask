import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const preferences = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))
vi.mock('@h-ai/capacitor', () => ({ capacitor: { preferences } }))
vi.mock('../src/lib/cloud', () => ({
  getData(result: { success: boolean }) {
    if (!result.success)
      throw new Error('Save failed')
  },
}))

const toggle = vi.fn()
const setAttribute = vi.fn()
const removeAttribute = vi.fn()
const style = { setProperty: vi.fn(), removeProperty: vi.fn() }
let host: EventTarget

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  host = new EventTarget()
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('window', Object.assign(host, { matchMedia: () => media }))
  vi.stubGlobal('document', { documentElement: { classList: { toggle }, setAttribute, removeAttribute, style } })
  preferences.set.mockResolvedValue({ success: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('honors a saved theme until system mode is selected, including stale WebView media queries', async () => {
  preferences.get.mockResolvedValue({ success: true, data: 'dark' })
  const { appearance } = await import('../src/lib/theme.svelte')
  await appearance.load()
  host.dispatchEvent(Object.assign(new Event('ai-ask-appearance'), { dark: false }))
  expect(toggle).toHaveBeenLastCalledWith('dark', true)
  await appearance.set('system')
  expect(preferences.set).toHaveBeenCalledWith('theme', 'system')
  expect(toggle).toHaveBeenLastCalledWith('dark', false)
  host.dispatchEvent(Object.assign(new Event('ai-ask-appearance'), { dark: true }))
  expect(toggle).toHaveBeenLastCalledWith('dark', true)
  await appearance.set('light')
  expect(toggle).toHaveBeenLastCalledWith('dark', false)
})

it('uses the system for an unknown preference and retains the selection when saving fails', async () => {
  preferences.get.mockResolvedValue({ success: true, data: 'unknown' })
  const { appearance } = await import('../src/lib/theme.svelte')
  await appearance.load()
  preferences.set.mockResolvedValueOnce({ success: false })
  await expect(appearance.set('dark')).rejects.toThrow('Save failed')
  expect(appearance.theme).toBe('system')
  expect(toggle).toHaveBeenLastCalledWith('dark', false)
})

it('applies an installed Hai palette and clears it when switching to system mode', async () => {
  preferences.get.mockResolvedValue({ success: true, data: 'night' })
  const { appearance } = await import('../src/lib/theme.svelte')
  await appearance.load()
  expect(setAttribute).toHaveBeenCalledWith('data-theme', 'night')
  expect(toggle).toHaveBeenLastCalledWith('dark', true)
  await appearance.set('eye-care')
  expect(setAttribute).toHaveBeenCalledWith('data-theme', 'eye-care')
  expect(toggle).toHaveBeenLastCalledWith('dark', false)
  await appearance.set('system')
  expect(removeAttribute).toHaveBeenLastCalledWith('data-theme')
  expect(style.removeProperty).toHaveBeenCalledWith('--ask-theme-brand')
})
