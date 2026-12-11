import anthropicIcon from './platform-icons/anthropic.svg'
import wenxinIcon from './platform-icons/baidu.svg'
import doubaoIcon from './platform-icons/bytedance.svg'
// 引入静态图标，确保 Tauri 安全策略下也能正常显示
import chatgptIcon from './platform-icons/chatgpt.svg'
import copilotIcon from './platform-icons/copilot.svg'
import deepseekIcon from './platform-icons/deepseek.svg'
import geminiIcon from './platform-icons/gemini.svg'
import githubCopilotIcon from './platform-icons/github-copilot.svg'
import grokIcon from './platform-icons/grok.svg'
import kimiIcon from './platform-icons/kimi.svg'
import qianwenIcon from './platform-icons/qianwen.svg'
import yuanbaoIcon from './platform-icons/tencent.svg'

/**
 * AI平台配置接口
 */
export interface AIPlatform {
  id: string // 唯一标识
  name: string // 平台名称
  icon: string // 图标URL或路径
  url: string // 访问网址
  enabled: boolean // 是否启用
  isCustom: boolean // 是否自定义平台
  sortOrder: number // 排序权重
  userAgent?: string // 自定义User Agent（可选）
  selectionToolbarAvailable?: boolean // 是否可用于划词工具栏
  preload?: boolean // 是否启动时预加载
}

export const DEFAULT_AI_PLATFORM_ICON
  = 'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'40\' height=\'40\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'currentColor\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Ccircle cx=\'12\' cy=\'12\' r=\'10\'/%3E%3C/svg%3E'

/** 内置 AI 平台列表。 */
export const BUILT_IN_AI_PLATFORMS: AIPlatform[] = [
  // 国际平台
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    icon: chatgptIcon,
    url: 'https://chat.openai.com',
    enabled: true,
    isCustom: false,
    sortOrder: 1,
    selectionToolbarAvailable: true,
    preload: false,
  },
  {
    id: 'claude',
    name: 'Claude',
    icon: anthropicIcon,
    url: 'https://claude.ai',
    enabled: true,
    isCustom: false,
    sortOrder: 2,
    selectionToolbarAvailable: true,
    preload: false,
  },
  {
    id: 'gemini',
    name: 'Gemini',
    icon: geminiIcon,
    url: 'https://gemini.google.com',
    enabled: true,
    isCustom: false,
    sortOrder: 3,
    selectionToolbarAvailable: true,
    preload: false,
  },
  {
    id: 'copilot',
    name: 'Copilot',
    icon: copilotIcon,
    url: 'https://copilot.microsoft.com',
    enabled: true,
    isCustom: false,
    sortOrder: 4,
    selectionToolbarAvailable: false,
    preload: false,
  },
  {
    id: 'grok',
    name: 'Grok',
    icon: grokIcon,
    url: 'https://grok.x.ai',
    enabled: true,
    isCustom: false,
    sortOrder: 5,
    selectionToolbarAvailable: false,
    preload: false,
  },
  {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    icon: githubCopilotIcon,
    url: 'https://github.com/copilot',
    enabled: true,
    isCustom: false,
    sortOrder: 6,
    selectionToolbarAvailable: false,
    preload: false,
  },
  // 国内平台
  {
    id: 'deepseek',
    name: 'DeepSeek',
    icon: deepseekIcon,
    url: 'https://chat.deepseek.com',
    enabled: true,
    isCustom: false,
    sortOrder: 7,
    selectionToolbarAvailable: true,
    preload: false,
  },
  {
    id: 'kimi',
    name: 'Kimi',
    icon: kimiIcon,
    url: 'https://kimi.moonshot.cn',
    enabled: true,
    isCustom: false,
    sortOrder: 8,
    selectionToolbarAvailable: false,
    preload: false,
  },
  {
    id: 'wenxin',
    name: '文心一言',
    icon: wenxinIcon,
    url: 'https://yiyan.baidu.com',
    enabled: true,
    isCustom: false,
    sortOrder: 10,
    selectionToolbarAvailable: false,
    preload: false,
  },
  {
    id: 'doubao',
    name: '豆包',
    icon: doubaoIcon,
    url: 'https://www.doubao.com',
    enabled: true,
    isCustom: false,
    sortOrder: 11,
    selectionToolbarAvailable: false,
    preload: false,
  },
  {
    id: 'yuanbao',
    name: '腾讯元宝',
    icon: yuanbaoIcon,
    url: 'https://yuanbao.tencent.com',
    enabled: true,
    isCustom: false,
    sortOrder: 12,
    selectionToolbarAvailable: false,
    preload: false,
  },
  {
    id: 'qianwen',
    name: '千问',
    icon: qianwenIcon,
    // 使用 www 入口，兼容部分网络环境下 apex 域名解析/跳转异常
    url: 'https://www.qianwen.com',
    enabled: true,
    isCustom: false,
    sortOrder: 13,
    selectionToolbarAvailable: true,
    preload: false,
  },
]
