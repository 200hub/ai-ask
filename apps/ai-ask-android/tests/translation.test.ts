import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { BUILT_IN_TRANSLATION_PLATFORMS } from 'ai-ask-shared/platforms'
import { beforeEach, expect, it, vi } from 'vitest'
import { TranslationPreferences, translatorFor, translatorUrl } from '../src/lib/translation.svelte'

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
  expect(translatorUrl('youdao')).toBe('https://fanyi.youdao.com/#/TextTranslate')
  expect(translatorUrl('baidu')).toBe('https://fanyi.baidu.com/m/trans')
  expect(translatorUrl('https://other.example')).toBe(translatorFor('google').url)
})

// 在无原生桥的上下文执行 APK 内的同一脚本，检查重定向、重复回调和原网页恢复。
const layout = readFileSync(new URL('../android/app/src/main/res/raw/translation_layout.js', import.meta.url), 'utf8')
function translationPage(url: string) {
  const styles: { id: string, textContent: string }[] = []
  const document = {
    querySelector: (selector: string) => styles.find(style => selector === `style#${style.id}`),
    createElement: () => ({ remove: () => styles.pop() }),
    head: { append: (style: typeof styles[number]) => styles.push(style) },
  }
  return {
    styles,
    apply: (focused: boolean) => runInNewContext(`(${layout})(focused)`, { location: new URL(url), document, focused }),
  }
}

it.each(BUILT_IN_TRANSLATION_PLATFORMS)('can undo the mobile layout for $id without duplicating styles', ({ id }) => {
  const page = translationPage(translatorUrl(id))
  page.apply(true)
  page.apply(true)
  expect(page.styles).toHaveLength(1)
  expect(page.styles[0].textContent).toContain('display: none')
  page.apply(false)
  expect(page.styles).toHaveLength(0)
})

it.each(['https://www.deepl.com/en/translator', 'https://cn.bing.com/translator/'])('recognizes the translated route %s', (url) => {
  const page = translationPage(url)
  page.apply(true)
  expect(page.styles).toHaveLength(1)
})

it.each(['https://www.bing.com/search', 'https://www.deepl.com/en/login', 'https://translate.google.com.example.org/', 'http://fanyi.youdao.com/'])('leaves other pages alone at %s', (url) => {
  const page = translationPage(url)
  page.apply(true)
  expect(page.styles).toHaveLength(0)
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
