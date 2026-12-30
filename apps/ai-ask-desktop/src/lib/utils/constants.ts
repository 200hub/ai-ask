/**
 * 桌面端沿用共享的模型与翻译平台目录。
 */
export { BUILT_IN_AI_PLATFORMS, BUILT_IN_TRANSLATION_PLATFORMS, DEFAULT_AI_PLATFORM_ICON } from 'ai-ask-shared/platforms'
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
 * 应用信息
 */
export const APP_INFO = {
  name: 'AI Ask',
  version: '0.0.1-beta.34',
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

export const QUICK_NOTES = {
  SHORTCUTS: ['CommandOrControl+Alt+N', 'CommandOrControl+Shift+N', 'Alt+Shift+N'],
  WINDOW_KEY: 'quick_notes_window',
  TABS_KEY: 'quick_notes_tabs_',
  LABEL: 'quick-notes',
  OWNER: 'quick-notes:owner',
  PLACE: 'quick-notes:place',
  PLACED: 'quick-notes:placed:',
  PLACEMENT_TIMEOUT_MS: 10_000,
  HIDE: 'quick-notes:hide',
  FOCUS: 'quick-notes:focus',
} as const

export const GLOBAL_SHORTCUT_SETTINGS = [
  { kind: 'globalHotkey', options: AVAILABLE_SHORTCUTS },
  { kind: 'translationHotkey', options: TRANSLATION_SHORTCUTS },
  { kind: 'selectionToolbarHotkey', options: SELECTION_TOOLBAR_SHORTCUTS },
  { kind: 'quickNotesHotkey', options: QUICK_NOTES.SHORTCUTS },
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
  /** 等待子 WebView 加载完成的最长时间（毫秒） - 用于新创建的 WebView */
  CHILD_WEBVIEW_READY_TIMEOUT_MS: 8000,
  /** 恢复窗口布局时先等一小段时间，避免把零尺寸当成加载失败。 */
  WEBVIEW_LAYOUT_RECHECK_MS: 100,
  /** 首次打开失败后只自动重试一次。 */
  WEBVIEW_RETRY_DELAY_MS: 500,
} as const

/**
 * 事件名称常量
 */
export const EVENTS = {
  /** 隐藏所有 webviews 事件 */
  HIDE_ALL_WEBVIEWS: 'hideAllWebviews',
  /** 恢复 webviews 事件 */
  RESTORE_WEBVIEWS: 'restoreWebviews',
  REFRESH_CHAT: 'refreshWebview',
  /** 确保翻译可见事件 */
  ENSURE_TRANSLATION_VISIBLE: 'ensureTranslationVisible',
  /** 注入结果（通过特殊导航传回） */
  CHILD_WEBVIEW_INJECTION_RESULT: 'child-webview:injection-result',
  CHILD_WEBVIEW_INITIAL_FAILURE: 'child-webview:initial-failure',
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
export const STORE_CHANGE_EVENT = 'app-store-changed'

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
  /** 未绑定显示器时限制异常坐标，已绑定的位置由原生工作区验证。 */
  POSITION_SANITY_LIMIT_X: 7680,
  POSITION_SANITY_LIMIT_Y: 4320,
  WINDOW_LABEL_PREFIX: 'desktop-note-',
  WINDOW_ROUTE: '/sticky-note',
  SAVE_DEBOUNCE_MS: 250,
  SYNC_DEBOUNCE_MS: 350,
  GEOMETRY_DEBOUNCE_MS: 250,
  GEOMETRY_CAPTURE_EVENT: 'desktop-note:capture-geometry',
  SESSION_QUERY_EVENT: 'desktop-note:query-session',
  SIGN_IN_REQUIRED_EVENT: 'desktop-note:sign-in-required',
} as const

/** Hai Markdown 私密预览标记，用于显示按次加载外部图片的操作。 */
export const MARKDOWN_PREVIEW = {
  BLOCKED_IMAGE_CLASS: 'hai-md-image-placeholder',
} as const

export const TODO_FOCUS = {
  SETTINGS_KEY: 'desktop_display_v1:',
  PAPER_KEY: 'note_transparency_v1:',
  CHANGED: 'todo-focus:changed',
  ACTION: 'todo-focus:action',
  LOCATE: 'todo-focus:locate',
  POSITION: 'todo-focus:position',
  PAUSE_MS: 30 * 60 * 1000,
  POSITIONS: ['taskbar', 'top', 'bottom', 'left', 'right'],
  BACKGROUNDS: ['auto', 'navy', 'cream', 'jade'],
  DAYS: [-1, 0, 1, 3, 7],
  MAX_PAPER: 60,
  MAX_BAR: 40,
} as const

/** Hai 云端连接与原生退出协议。 */
export const HAI_SYNC = {
  DEFAULT_SERVER_URL: import.meta.env.PUBLIC_SUPABASE_URL || import.meta.env.PUBLIC_API_BASE || '',
  SUPABASE_URL: import.meta.env.PUBLIC_SUPABASE_URL || '',
  SUPABASE_KEY: import.meta.env.PUBLIC_SUPABASE_KEY || '',
  REQUEST_TIMEOUT_MS: 15000,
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

export const WEB_MODELS = {
  ids: ['deepseek', 'qianwen', 'doubao'],
  port: 17653,
  idleMs: 180000,
  loadTimeout: 20000,
  replyTimeout: 110000,
  maxPrompt: 64000,
} as const

export const KNOWLEDGE = {
  OPEN: 'knowledge:open',
  PAGE_SIZE: 40,
  FILE_DELAY_MS: 500,
  SCAN_INTERVAL_MS: 15_000,
  MINIMAP_MIN_CHARS: 1800,
  SEARCH_DELAY_MS: 140,
} as const
