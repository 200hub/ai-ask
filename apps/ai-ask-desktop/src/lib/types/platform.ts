import type { AIPlatform, TranslationPlatform } from 'ai-ask-shared/platforms'

export type { AIPlatform, TranslationPlatform } from 'ai-ask-shared/platforms'

/**
 * 平台类型枚举
 */
export enum PlatformType {
  AI = 'ai',
  TRANSLATION = 'translation',
}

/**
 * 内置AI平台列表类型
 */
export type BuiltInPlatforms = readonly AIPlatform[]

/**
 * 内置翻译平台列表类型
 */
export type BuiltInTranslationPlatforms = readonly TranslationPlatform[]
