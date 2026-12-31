import { capacitor } from '@h-ai/capacitor'
import { BUILT_IN_TRANSLATION_PLATFORMS } from 'ai-ask-shared/platforms'
import { SvelteURL } from 'svelte/reactivity'
import { getData } from './cloud'

const preference = 'default-translator'

/**
 * 按标识从内置目录选择翻译网站。无偏好或标识已失效时沿用桌面首选 Google。
 * @param id - 本机保存的标识或本次选择
 * @returns 目录中的平台，忽略任何外部传入的网址
 * @example translatorFor('deepl').url
 */
export function translatorFor(id: string | null) {
  return BUILT_IN_TRANSLATION_PLATFORMS.find(platform => platform.id === id) ?? BUILT_IN_TRANSLATION_PLATFORMS[0]
}

/** 直接打开厂商的文本翻译页，跳过助手和功能入口。 @example translatorUrl('baidu') */
export function translatorUrl(id: string) {
  const site = translatorFor(id)
  if (site.id === 'baidu')
    return new SvelteURL('/m/trans', site.url).href
  if (site.id === 'youdao')
    return new SvelteURL('/#/TextTranslate', site.url).href
  return site.url
}

/**
 * 翻译平台偏好仅保存在设备上。翻译页临时切换不写入此偏好。
 * @example await translationPreferences.save('bing')
 */
export class TranslationPreferences {
  private defaultId = $state<string>()
  busy = $state(false)
  error = $state('')

  get ready() { return this.defaultId !== undefined }

  /** 从本次选择或默认偏好解析平台。 @example translationPreferences.platform('baidu') */
  platform(temporary?: string) {
    return translatorFor(temporary ?? this.defaultId ?? null)
  }

  /** 读取失败时允许重试，不自动导航到其他服务。 @example await translationPreferences.load() */
  async load() {
    if (this.busy)
      return
    this.busy = true
    this.error = ''
    try {
      this.defaultId = translatorFor(getData(await capacitor.preferences.get(preference))).id
    }
    catch {
      this.error = 'android.translation.readFailed'
    }
    finally { this.busy = false }
  }

  /** 仅设置页调用，写入失败时恢复已保存的选择。 @example await translationPreferences.save('deepl') */
  async save(id: string) {
    if (!this.ready || this.busy || translatorFor(id).id !== id)
      return
    const previous = this.defaultId
    this.busy = true
    this.error = ''
    this.defaultId = id
    try {
      getData(await capacitor.preferences.set(preference, id))
    }
    catch {
      this.defaultId = previous
      this.error = 'translationSettings.setDefaultError'
    }
    finally { this.busy = false }
  }
}

export const translationPreferences = new TranslationPreferences()
