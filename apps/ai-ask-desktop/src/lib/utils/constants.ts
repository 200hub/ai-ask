/**
 * 内置AI平台配置
 */
import type { TranslationPlatform } from '../types/platform'

export { BUILT_IN_AI_PLATFORMS, DEFAULT_AI_PLATFORM_ICON } from 'ai-ask-shared/platforms'
export {
  DEFAULT_DESKTOP_NOTE_TODO_PREFERENCES,
  DESKTOP_NOTE_TODO_INDENT_SIZE,
  DESKTOP_NOTE_TODO_MARKDOWN_TAB_SIZE,
  DESKTOP_NOTE_TODO_MAX_DEPTH,
  DESKTOP_NOTE_TODO_METADATA_PREFIX,
  DESKTOP_NOTE_TODO_METADATA_SUFFIX,
  DESKTOP_NOTE_TODO_PRIORITIES,
  DESKTOP_NOTE_TODO_SORT_MODES,
} from 'ai-ask-shared/todo-constants'

export const PROXY = {
  DEFAULT_HOST: '127.0.0.1',
  DEFAULT_PORT: '7890',
  DEFAULT_SCHEME: 'http',
  DEFAULT_HTTP_PORT: 80,
  MIN_PORT: 1,
  MAX_PORT: 65535,
  SCHEMES: ['http:', 'socks5:'] as readonly string[],
} as const

export const DESKTOP_UPDATE = {
  NOTES_MAX_LENGTH: 6000,
} as const

/**
 * 内置翻译平台列表
 */
export const BUILT_IN_TRANSLATION_PLATFORMS: TranslationPlatform[] = [
  {
    id: 'google',
    name: 'Google翻译',
    icon: 'https://ssl.gstatic.com/translate/favicon.ico',
    url: 'https://translate.google.com/?sl=auto&tl=zh-CN&op=translate',
    enabled: true,
    supportLanguages: ['zh-CN', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru'],
  },
  {
    id: 'deepl',
    name: 'DeepL',
    icon: 'https://www.deepl.com/img/favicon/favicon_96.png',
    url: 'https://www.deepl.com/translator#auto/zh/',
    enabled: true,
    supportLanguages: ['zh-CN', 'en', 'ja', 'de', 'fr', 'es', 'it', 'nl', 'pl', 'pt', 'ru'],
  },
  {
    id: 'youdao',
    name: '有道翻译',
    icon: 'https://shared.ydstatic.com/images/favicon.ico',
    url: 'https://fanyi.youdao.com',
    enabled: true,
    supportLanguages: ['zh-CN', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru'],
  },
  {
    id: 'baidu',
    name: '百度翻译',
    icon: 'https://fanyi.baidu.com/favicon.ico',
    url: 'https://fanyi.baidu.com',
    enabled: true,
    supportLanguages: ['zh-CN', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'th', 'ar'],
  },
  {
    id: 'bing',
    name: '微软翻译',
    icon: 'https://www.bing.com/favicon.ico',
    url: 'https://www.bing.com/translator',
    enabled: true,
    supportLanguages: ['zh-CN', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'ar', 'hi'],
  },
]

/**
 * 应用信息
 */
export const APP_INFO = {
  name: 'AI Ask',
  version: '0.0.1-beta.14',
  description: '一个简洁高效的AI问答助手',
  author: 'AI Ask Team',
  repository: 'https://github.com/200hub/ai-ask',
  /** 缺陷反馈（Issues）页面地址 */
  issues: 'https://github.com/200hub/ai-ask/issues',
}

/**
 * 快捷键列表（用于配置界面展示）
 */
export const AVAILABLE_SHORTCUTS = [
  'CommandOrControl+Shift+A',
  'CommandOrControl+Shift+Q',
  'CommandOrControl+Shift+W',
  'CommandOrControl+Shift+E',
  'CommandOrControl+Alt+A',
  'CommandOrControl+Alt+Q',
  'Alt+Shift+A',
  'Alt+Shift+Q',
]

/**
 * 翻译快捷键列表
 */
export const TRANSLATION_SHORTCUTS = [
  'CommandOrControl+Shift+T',
  'CommandOrControl+Shift+Y',
  'CommandOrControl+Alt+T',
  'Alt+Shift+T',
]

/**
 * 划词工具栏快捷键列表
 */
export const SELECTION_TOOLBAR_SHORTCUTS = [
  'CommandOrControl+Shift+S',
  'CommandOrControl+Shift+D',
  'CommandOrControl+Alt+S',
  'Alt+Shift+S',
]

export const GLOBAL_SHORTCUT_SETTINGS = [
  { kind: 'globalHotkey', options: AVAILABLE_SHORTCUTS },
  { kind: 'translationHotkey', options: TRANSLATION_SHORTCUTS },
  { kind: 'selectionToolbarHotkey', options: SELECTION_TOOLBAR_SHORTCUTS },
] as const

export const GLOBAL_SHORTCUT_OPTIONS = GLOBAL_SHORTCUT_SETTINGS.flatMap(({ options }) => options)

export const GLOBAL_SHORTCUT_COMMANDS = {
  GET_STATUSES: 'get_global_shortcut_statuses',
  SET: 'set_global_shortcut',
} as const

/**
 * 默认窗口配置
 */
export const DEFAULT_WINDOW_CONFIG = {
  width: 1200,
  height: 800,
  minWidth: 900,
  minHeight: 600,
}

/**
 * 时间相关常量（毫秒）
 */
export const TIMING = {
  PLATFORM_PRELOAD_DELAY_MS: 1000,
  /** 错误消息自动清除时间 */
  ERROR_AUTO_CLEAR_MS: 5000,
  /** WebView 最小显示加载动画的时长（毫秒） */
  MIN_WEBVIEW_LOADING_MS: 800,
  /** WebView 复用场景下的最小加载动画时长（毫秒），用于加速已存在窗口的切换体验 */
  MIN_WEBVIEW_LOADING_WARM_MS: 120,
  /** WebView 聚焦后额外的就绪等待时间（毫秒） */
  WEBVIEW_READY_EXTRA_DELAY_MS: 200,
  /** 等待子 WebView 加载完成的最长时间（毫秒） - 用于新创建的 WebView */
  CHILD_WEBVIEW_READY_TIMEOUT_MS: 8000,
} as const

/**
 * 网络相关常量
 */
export const NETWORK = {
  /** 代理测试目标 URL */
  PROXY_TEST_URL: 'https://www.google.com',
} as const

/**
 * 事件名称常量
 */
export const EVENTS = {
  /** 隐藏所有 webviews 事件 */
  HIDE_ALL_WEBVIEWS: 'hideAllWebviews',
  /** 恢复 webviews 事件 */
  RESTORE_WEBVIEWS: 'restoreWebviews',
  /** 打开设置事件 */
  OPEN_SETTINGS: 'open-settings',
  /** 翻译快捷键触发事件 */
  TRANSLATION_HOTKEY_TRIGGERED: 'translation-hotkey-triggered',
  /** 确保翻译可见事件 */
  ENSURE_TRANSLATION_VISIBLE: 'ensureTranslationVisible',
  /** 注入结果（通过特殊导航传回） */
  CHILD_WEBVIEW_INJECTION_RESULT: 'child-webview:injection-result',
  SELECTION_RESULT_STATE: 'selection-result:state',
  /** 划词工具栏临时禁用状态更新事件 */
  SELECTION_TOOLBAR_TEMP_DISABLE_CHANGED: 'selection-toolbar:temporary-disable-changed',
} as const

/**
 * 桌面便签颜色预设
 */
export const DESKTOP_NOTE_COLOR_PRESETS = [
  { id: 'sunny', name: 'Sunny', background: '#FFF4B5', accent: '#E5B300', text: '#3A2A00' },
  { id: 'mint', name: 'Mint', background: '#DDF8E8', accent: '#23A56B', text: '#123A27' },
  { id: 'sky', name: 'Sky', background: '#DDEEFF', accent: '#2B78E4', text: '#102A43' },
  { id: 'lavender', name: 'Lavender', background: '#EEE6FF', accent: '#7C4DFF', text: '#28185A' },
  { id: 'rose', name: 'Rose', background: '#FFE2EA', accent: '#E64980', text: '#5B1830' },
  { id: 'slate', name: 'Slate', background: '#E6ECF5', accent: '#52667A', text: '#1E2933' },
] as const

export const DESKTOP_NOTE_TODO_PREFERENCES_KEY_PREFIX = 'note_todo_preferences_'

/**
 * 桌面便签默认配置
 */
export const DESKTOP_NOTES = {
  DEFAULT_WIDTH: 320,
  DEFAULT_HEIGHT: 280,
  MIN_WIDTH: 240,
  MIN_HEIGHT: 180,
  DEFAULT_OFFSET_X: 120,
  DEFAULT_OFFSET_Y: 120,
  DEFAULT_OFFSET_STEP: 24,
  DEFAULT_COLOR: 'sunny',
  /** 默认参考屏幕逻辑宽度（测试/SSR 环境无 screen 对象时的回退值） */
  DEFAULT_SCREEN_WIDTH: 1920,
  /** 默认参考屏幕逻辑高度（测试/SSR 环境无 screen 对象时的回退值） */
  DEFAULT_SCREEN_HEIGHT: 1080,
  /** 旧版全局坐标的合理范围。带显示器标识的新坐标使用原生工作区验证。 */
  POSITION_SANITY_LIMIT_X: 7680,
  POSITION_SANITY_LIMIT_Y: 4320,
  WINDOW_LABEL_PREFIX: 'desktop-note-',
  WINDOW_ROUTE: '/sticky-note',
  SAVE_DEBOUNCE_MS: 250,
  SYNC_DEBOUNCE_MS: 800,
  SYNC_SUCCESS_STATUS_MS: 3000,
  SYNC_ERROR_STATUS_MS: 5000,
  GEOMETRY_DEBOUNCE_MS: 250,
  GEOMETRY_CAPTURE_EVENT: 'desktop-note:capture-geometry',
  MAX_NOTES_PER_SYNC: 100,
} as const

/** Hai Markdown 私密预览标记，用于显示按次加载外部图片的操作。 */
export const MARKDOWN_PREVIEW = {
  BLOCKED_IMAGE_CLASS: 'hai-md-image-placeholder',
} as const

/** Hai 云端连接与原生退出协议。 */
export const HAI_SYNC = {
  DEFAULT_SERVER_URL: import.meta.env.PUBLIC_SUPABASE_URL || import.meta.env.PUBLIC_API_BASE || '',
  SUPABASE_URL: import.meta.env.PUBLIC_SUPABASE_URL || '',
  SUPABASE_KEY: import.meta.env.PUBLIC_SUPABASE_KEY || '',
  REQUEST_TIMEOUT_MS: 15000,
  POLL_INTERVAL_MS: 15000,
  PASSWORD_MIN_LENGTH: 8,
  CLIENT_NAME: 'ai-ask-desktop',
  TERMINAL_TYPE: 'desktop',
} as const

export const APP_EXIT = {
  BEFORE_EVENT: 'app-before-exit',
  FAILED_EVENT: 'app-exit-failed',
  COMPLETE_COMMAND: 'complete_exit_flush',
} as const

/**
 * 注入相关常量
 */
export const INJECTION = {
  DOM_POLL_MS: 100,
  SUBMISSION_CONFIRM_TIMEOUT_MS: 5000,
  GEMINI_COMPOSER_TIMEOUT_MS: 12_000,
  /** 默认选择器超时时间（毫秒） */
  DEFAULT_TIMEOUT_MS: 5000,
  /** 默认最大重试次数 */
  DEFAULT_MAX_RETRIES: 3,
  /** 重试延迟时间（毫秒） */
  RETRY_DELAY_MS: 1000,
  /** AI 聊天提取超时时间（毫秒） */
  CHAT_EXTRACT_TIMEOUT_MS: 30000,
  /** AI 聊天轮询间隔（毫秒） */
  CHAT_POLL_INTERVAL_MS: 1000,
  /** 默认提取输出格式 */
  DEFAULT_EXTRACT_OUTPUT_FORMAT: 'text' as const,
} as const

// Export individual constants for convenience
export const DEFAULT_INJECTION_TIMEOUT = INJECTION.DEFAULT_TIMEOUT_MS
export const DEFAULT_MAX_RETRIES = INJECTION.DEFAULT_MAX_RETRIES
export const INJECTION_RETRY_DELAY = INJECTION.RETRY_DELAY_MS
export const DEFAULT_EXTRACT_OUTPUT_FORMAT = INJECTION.DEFAULT_EXTRACT_OUTPUT_FORMAT

/**
 * 代码语言识别相关常量
 */
export const KNOWN_CODE_LANGUAGES = [
  // 以下列表为统一支持的代码语言关键字，用于：
  // 1. 语言识别归一化校验（见 injection-format.ts）
  // 2. 生成 fenced code block 的语言前缀
  // 3. 后续扩展时可直接在此追加，避免散落硬编码
  'assembly',
  'bash',
  'c',
  'csharp',
  'cpp',
  'css',
  'dart',
  'elixir',
  'erlang',
  'go',
  'graphql',
  'html',
  'java',
  'javascript',
  'json',
  'kotlin',
  'lua',
  'markdown',
  'objective-c',
  'perl',
  'php',
  'plaintext',
  'powershell',
  'python',
  'r',
  'ruby',
  'rust',
  'scala',
  'sql',
  'swift',
  'typescript',
  'xml',
  'yaml',
] as const

export const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  // 常用别名映射：兼容平台 DOM 中常出现的缩写/变体，统一到 KNOWN_CODE_LANGUAGES
  'js': 'javascript',
  'jsx': 'javascript',
  'node': 'javascript',
  'ts': 'typescript',
  'tsx': 'typescript',
  'py': 'python',
  'sh': 'bash',
  'shell': 'bash',
  'shellscript': 'bash',
  'zsh': 'bash',
  'bash': 'bash',
  'ps': 'powershell',
  'ps1': 'powershell',
  'powershell': 'powershell',
  'cplusplus': 'cpp',
  'c++': 'cpp',
  'c#': 'csharp',
  'cs': 'csharp',
  'golang': 'go',
  'objc': 'objective-c',
  'objectivec': 'objective-c',
  'yml': 'yaml',
  'plain': 'plaintext',
  'plaintext': 'plaintext',
  'text': 'plaintext',
}

export const CODE_LANGUAGE_LABEL_MAX_LENGTH = 32
// 语言标签最大长度：防止把整段描述性文字误识别为语言（仅接受短 token）

/**
 * 剪贴板相关常量（Clipboard related constants）
 */
export const CLIPBOARD = {
  /** 复制后等待剪贴板内容变化的最长时间（毫秒） */
  WAIT_TIMEOUT_MS: 5000,
  /** 轮询检测剪贴板变化的时间间隔（毫秒） */
  POLL_INTERVAL_MS: 120,
  /** 认为剪贴板内容有效所需的最少非空白字符数 */
  MIN_NON_WHITESPACE: 1,
  /** 使用 execCommand 回退方案时隐藏 textarea 的屏幕位置（像素） */
  OFFSCREEN_POSITION_PX: -9999,
} as const

/**
 * 调试 / 注入 UI 相关常量
 * 为顶部浮动调试控件预留的逻辑像素高度
 */
export const DEBUG_FLOATING_CONTROLS_OFFSET = 120

/**
 * 划词工具栏配置常量
 */
export const SELECTION_TOOLBAR = {
  /** 工具栏窗口宽度（逻辑像素） */
  WINDOW_WIDTH: 120,
  /** 工具栏窗口高度（逻辑像素） */
  WINDOW_HEIGHT: 38,
  /** 相对于光标位置的水平偏移量（逻辑像素） */
  CURSOR_OFFSET_X: 10,
  /** 相对于光标位置的垂直偏移量（逻辑像素） */
  CURSOR_OFFSET_Y: 12,
  /** 触发工具栏显示所需的最小选中文本长度 */
  MIN_SELECTION_LENGTH: 2,
  /** 工具栏显示后在无操作时自动隐藏的时间（毫秒） */
  AUTO_HIDE_DELAY_MS: 2000,
  /** 文本选择事件的防抖时间（毫秒） */
  SELECTION_DEBOUNCE_MS: 300,
  /** 选区清空后隐藏工具栏前的防抖时间（毫秒） */
  SELECTION_CLEAR_DEBOUNCE_MS: 120,
  /** 临时禁用默认时长（毫秒） */
  TEMP_DISABLE_DURATION_MS: 15 * 60 * 1000,
  /** 临时禁用预设时长列表（毫秒） */
  TEMP_DISABLE_PRESETS_MS: [5 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000] as const,
} as const

/**
 * 划词浮动结果窗口配置常量
 */
export const SELECTION_RESULT_WINDOW = {
  PROVIDER_READY_TIMEOUT_MS: 20_000,
  GEMINI_DOCUMENT_FALLBACK_DELAY_MS: 4_000,
  /** 结果窗口宽度（逻辑像素） */
  WINDOW_WIDTH: 360,
  /** 结果窗口默认高度（逻辑像素） */
  WINDOW_HEIGHT: 240,
  /** 结果窗口最小高度（逻辑像素） */
  MIN_HEIGHT: 120,
  /** 结果窗口最大高度（逻辑像素） */
  MAX_HEIGHT: 400,
  /** 结果窗口与工具栏的垂直间距（逻辑像素） */
  VERTICAL_GAP: 8,
  /** 结果展示后的自动关闭延迟时间（毫秒） */
  AUTO_CLOSE_DELAY_MS: 30000,
  /** 注入超时时间（毫秒） */
  INJECTION_TIMEOUT_MS: 60000,
  RESPONSE_STABILITY_MS: 600,
  /** 注入轮询间隔（毫秒） */
  INJECTION_POLL_INTERVAL_MS: 1000,
} as const

/**
 * 翻译平台语言代码映射
 * 将内部 locale 代码映射到各翻译平台的语言代码
 */
export const TRANSLATION_LANG_CODES = {
  /** Google Translate 语言代码 */
  google: {
    'zh-CN': 'zh-CN',
    'en-US': 'en',
    'ja-JP': 'ja',
    'ko-KR': 'ko',
  },
  /** DeepL 语言代码 */
  deepl: {
    'zh-CN': 'zh',
    'en-US': 'en',
    'ja-JP': 'ja',
    'ko-KR': 'ko',
  },
  /** 有道翻译语言代码 */
  youdao: {
    'zh-CN': 'zh-CHS',
    'en-US': 'en',
    'ja-JP': 'ja',
    'ko-KR': 'ko',
  },
  /** 百度翻译语言代码 */
  baidu: {
    'zh-CN': 'zh',
    'en-US': 'en',
    'ja-JP': 'jp',
    'ko-KR': 'kor',
  },
  /** Bing Translator 语言代码 */
  bing: {
    'zh-CN': 'zh-Hans',
    'en-US': 'en',
    'ja-JP': 'ja',
    'ko-KR': 'ko',
  },
} as const

/**
 * 翻译注入相关常量（Translation injection）
 */
export const TRANSLATION_INJECTION = {
  /** 翻译结果提取超时时间（毫秒，比聊天略长） */
  EXTRACT_TIMEOUT_MS: 15000,
  /** 轮询翻译结果的时间间隔（毫秒） */
  POLL_INTERVAL_MS: 800,
  /** 填充文本操作的超时时间（毫秒） */
  FILL_TIMEOUT_MS: 5000,
  /** 点击操作的超时时间（毫秒） */
  CLICK_TIMEOUT_MS: 3000,
  /** 填充文本前的延迟时间（毫秒） */
  FILL_DELAY_MS: 300,
  /** 翻译操作的最大重试次数 */
  MAX_RETRIES: 3,
  /** 重试之间的等待时间（毫秒） */
  RETRY_DELAY_MS: 600,
} as const

/** 开发注入调试的边界、容量与超时；不用于业务发送确认。 */
export const DEBUG_INJECTION = {
  WEBVIEW_PREFIX: 'debug-',
  LOAD_TIMEOUT_MS: 15000,
  SCRIPT_TIMEOUT_MS: 5000,
  CONSOLE_STEP_DELAY_MS: 500,
  DIAGNOSTIC_STEP_DELAY_MS: 300,
  MAX_LOG_ENTRIES: 200,
  INPUT_SELECTOR: '#prompt-textarea',
  SEND_SELECTOR: 'button[data-testid="send-button"]',
  SEND_TEMPLATE: 'Send Message',
} as const
