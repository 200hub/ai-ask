import type { PluginListenerHandle } from '@capacitor/core'
import type { notePreviews } from './home'
import { registerPlugin } from '@capacitor/core'

/** 只允许主窗口申请下载固定仓库的 APK，安装时再核验缓存和用户选定的版本。@example await AppUpdates.status() */
export const AppUpdates = registerPlugin<{
  status: () => Promise<{ enabled: boolean, pending?: string, ready?: string }>
  download: (options: { version: string, size: number, sha256: string, title: string, message: string }) => Promise<void>
  install: (options: { version: string }) => Promise<{ permission: boolean }>
}>('AppUpdates')

/** 读写 Android 私有目录中的工作区。 */
export const WorkspaceStorage = registerPlugin<{
  read: () => Promise<{ data?: string, revision: string }>
  save: (snapshot: { data: string, revision: string }) => Promise<{ revision: string }>
  addListener: (event: 'changed', handle: () => void) => Promise<PluginListenerHandle>
}>('WorkspaceStorage')

/** 仅当前工作区可响应的组件点击。 @example { owner: '', id: 'example' } */
export interface WidgetTarget {
  /** 本地库为空串，已登录时为包含服务端的账号归属。 */
  owner: string
  /** 绑定的便签编号，失效时为空。 */
  id: string
  /** 组件中实际展示的版本。 */
  version: number
  /** 显示详情、刷新组件或操作单个任务。 */
  action: 'open' | 'refresh' | 'edit' | 'add' | 'toggle'
  /** 未排序的任务位置。 */
  index: number
  /** 组件中用户点击的原始勾选状态。 */
  completed?: boolean
}

/** 原生组件只接收摘要，点击事件不携带正文。 @example NoteWidgets.publish({ owner: '', notes: [] }) */
export const NoteWidgets = registerPlugin<{
  pin: (options: { owner: string, id: string }) => Promise<void>
  reminders: () => Promise<{ enabled: boolean }>
  publish: (snapshot: { revision: string, owner: string, locale: string, notes: ReturnType<typeof notePreviews>, force?: boolean }) => Promise<void>
  addListener: <T extends 'openNote' | 'syncTick' | 'quickNotes'>(event: T, handle: T extends 'openNote' ? (target: WidgetTarget) => void : T extends 'quickNotes' ? (target: { create: boolean }) => void : () => void) => Promise<PluginListenerHandle>
  scheduleCheck: (options: { delayMs: number }) => Promise<void>
  shortcutPermission: () => Promise<{ xiaomi: boolean, confirmed: boolean }>
  shortcutSettings: () => Promise<void>
  closeTask: (options?: { refreshed: boolean }) => Promise<void>
}>('NoteWidgets')

/** 独立网页视图的位置按宿主可视宽度换算。 @example ModelPage.hide() */
export const ModelPage = registerPlugin<{
  addListener: (event: 'loadFailed', handle: (event: { url: string }) => void) => Promise<PluginListenerHandle>
  show: (options: { url: string, translationFocus?: boolean, left: number, top: number, width: number, height: number, viewport: number }) => Promise<void>
  hide: () => Promise<void>
  back: () => Promise<{ handled: boolean }>
}>('ModelPage')
