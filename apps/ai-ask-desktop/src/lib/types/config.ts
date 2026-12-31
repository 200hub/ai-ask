import type { ThemeMode } from 'ai-ask-shared/appearance'
import {
  AVAILABLE_SHORTCUTS,
  QUICK_NOTES,
  SELECTION_TOOLBAR_SHORTCUTS,
  TRANSLATION_SHORTCUTS,
} from '../utils/constants'

/**
 * 应用配置接口
 */
export interface AppConfig {
  // 主题设置
  theme: ThemeMode

  // 语言设置
  locale?: 'zh-CN' | 'en-US' | 'ja-JP' | 'ko-KR'

  // 快捷键设置
  globalHotkey: string
  translationHotkey: string
  selectionToolbarHotkey: string
  quickNotesHotkey: string

  // 启动设置
  autoStart: boolean
  // 更新设置
  autoUpdateEnabled: boolean

  // 平台设置
  defaultPlatform: string | null
  lastUsedPlatform: string | null
  /** 仅本机显式开启统一对话。本机 API 仍需每次单独启动。 */
  gatewayEnabled: boolean

  // 翻译设置
  currentTranslator: string

  // 划词工具栏设置
  selectionToolbarEnabled: boolean
  selectionToolbarIgnoredApps: string[]
  selectionToolbarTemporaryDisabledUntil: number | null
  selectionToolbarTemporaryDisableDurationMs: number
  selectionToolbarDefaultPlatformId: string | null
  selectionToolbarUseFloatingWindow: boolean // 使用悬浮结果窗口，否则直接打开主窗口

  // 性能优化设置
  preloadDefaultPlatforms: boolean // 启动时预加载默认平台

  // 桌面便签设置
  desktopNotesEnabled: boolean
  desktopNotesSyncEnabled: boolean
  /** 本机独立控制 Markdown 文档参与云同步，Todo 沿用总开关。 */
  knowledgeSyncEnabled: boolean
  desktopNotesLastSyncedAt: number | null

  // 代理设置
  proxy?: ProxyConfig

  // 窗口设置
  windowSize: WindowSize
  windowPosition: WindowPosition | null

  // 其他设置
  firstRun: boolean
}

/**
 * 代理配置接口
 */
export interface ProxyConfig {
  type: 'system' | 'custom'
  host?: string
  port?: string
}

/**
 * 窗口尺寸接口
 */
export interface WindowSize {
  width: number
  height: number
}

/**
 * 窗口位置接口
 */
export interface WindowPosition {
  x: number
  y: number
}

/**
 * 默认配置
 */
export const DEFAULT_CONFIG: AppConfig = {
  theme: 'system',
  locale: 'zh-CN',
  globalHotkey: AVAILABLE_SHORTCUTS[0],
  translationHotkey: TRANSLATION_SHORTCUTS[0],
  selectionToolbarHotkey: SELECTION_TOOLBAR_SHORTCUTS[0],
  quickNotesHotkey: QUICK_NOTES.SHORTCUTS[0],
  autoStart: false,
  autoUpdateEnabled: false,
  defaultPlatform: null,
  lastUsedPlatform: null,
  gatewayEnabled: false,
  currentTranslator: 'google',
  selectionToolbarEnabled: true,
  selectionToolbarIgnoredApps: [],
  selectionToolbarTemporaryDisabledUntil: null,
  selectionToolbarTemporaryDisableDurationMs: 15 * 60 * 1000,
  selectionToolbarDefaultPlatformId: null,
  selectionToolbarUseFloatingWindow: false, // 默认不使用悬浮结果窗口
  preloadDefaultPlatforms: true, // 默认启用预加载
  desktopNotesEnabled: false,
  desktopNotesSyncEnabled: false,
  knowledgeSyncEnabled: true,
  desktopNotesLastSyncedAt: null,
  proxy: { type: 'system' },
  windowSize: {
    width: 1200,
    height: 800,
  },
  windowPosition: null,
  firstRun: true,
}

/**
 * 设置标签页类型
 */
export type SettingsTab = 'general' | 'platforms' | 'proxy' | 'translation' | 'desktop-notes' | 'sync' | 'about'

/**
 * 视图类型
 */
export type ViewType = 'welcome' | 'chat' | 'gateway' | 'knowledge' | 'translation' | 'settings' | 'debug' | 'toolbar'
