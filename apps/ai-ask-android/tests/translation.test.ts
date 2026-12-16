import { BUILT_IN_TRANSLATION_PLATFORMS } from 'ai-ask-shared/platforms'
import { beforeEach, expect, it, vi } from 'vitest'
import { TranslationPreferences, translatorFor } from '../src/lib/translation.svelte'

const preferences = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))
vi.mock('@h-ai/capacitor', () => ({ capacitor: { preferences } }))

beforeEach(() => vi.resetAllMocks())

it('uses the desktop translator catalog and keeps unknown preferences out of the website URL', () => {
  expect(BUILT_IN_TRANSLATION_PLATFORMS.map(item => item.id)).toEqual(['google', 'deepl', 'youdao', 'baidu', 'bing'])
  for (const item of BUILT_IN_TRANSLATION_PLATFORMS) {
    expect(translatorFor(item.id)).toBe(item)
    expect(new URL(item.url).protocol).toBe('https:')
  }
  expect(translatorFor('https://other.example')).toBe(translatorFor('google'))
  expect(translatorFor(null).id).toBe('google')
})

it('restores the default on re-entry without persisting a temporary selection', async () => {
  const choices = new TranslationPreferences()
  preferences.get.mockResolvedValue({ success: true, data: 'deepl' })
  await choices.load()
  expect(choices.platform().id).toBe('deepl')
  expect(choices.platform('baidu').id).toBe('baidu')
  expect(choices.platform().id).toBe('deepl')
  expect(preferences.set).not.toHaveBeenCalled()
  preferences.set.mockResolvedValue({ success: true })
  await choices.save('bing')
  expect(preferences.set).toHaveBeenCalledWith('default-translator', 'bing')
  expect(choices.platform().id).toBe('bing')
  expect(choices.error).toBe('')
})

it('retains the previous default on failed writes and never stores arbitrary addresses', async () => {
  const choices = new TranslationPreferences()
  preferences.get.mockResolvedValue({ success: true, data: 'youdao' })
  await choices.load()
  await choices.save('https://other.example')
  expect(preferences.set).not.toHaveBeenCalled()
  preferences.set.mockResolvedValue({ success: false, error: { code: 123 } })
  await choices.save('deepl')
  expect(choices.platform().id).toBe('youdao')
  expect(choices.error).toBe('translationSettings.setDefaultError')
  expect(choices.busy).toBe(false)
})

it('keeps a storage error recoverable without disabling other tabs', async () => {
  const choices = new TranslationPreferences()
  preferences.get.mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce({ success: true, data: 'bing' })
  await choices.load()
  expect(choices.error).toBeTruthy()
  expect(choices.busy).toBe(false)
  await choices.load()
  expect(choices.error).toBe('')
  expect(choices.platform().id).toBe('bing')
})
