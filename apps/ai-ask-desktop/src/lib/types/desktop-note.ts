/**
 * 桌面便签领域模型
 *
 * 说明：
 * - `deletedAt` 用于软删除标记（时间戳），null 表示活跃
 * - `visible` 编码在 bounds JSONB 中随云端同步
 * - `bounds` 仅在设备本地保存
 * - 使用 Hai Framework IAM 与同步服务进行云端同步
 */
import type { SyncedNoteRow } from 'ai-ask-contract'

export type DesktopNoteColor = SyncedNoteRow['color']
export type DesktopNoteKind = NonNullable<SyncedNoteRow['bounds']['kind']>

/**
 * 逻辑像素位置和大小。带 monitor 时，位置相对于该显示器的工作区。
 * 旧数据没有 monitor，位置相对于虚拟桌面原点。
 */
export interface DesktopNoteGeometry {
  x: number
  y: number
  width: number
  height: number
}

export interface DesktopNoteBounds extends DesktopNoteGeometry {
  monitor?: string
  preferredMonitor?: string
  monitorBounds?: Record<string, DesktopNoteGeometry>
}

/**
 * 同步状态（纯本地跟踪字段，不上传到云端）
 */
export interface DesktopNoteSyncState {
  /** 第一次离线修改前的云端版本，用于三方合并。 */
  base?: SyncedNoteRow
  /** 归属的云端实例与账号；退出账号后保留，避免被其他账号上传。 */
  ownerId?: string
  /** 本地有未推送的变更 */
  dirty: boolean
  /** 上次成功同步时间 */
  lastSyncedAt: number | null
}

export interface DesktopNote {
  id: string
  title: string
  content: string
  /** 未指定时兼容旧版 Markdown 便签。 */
  kind?: DesktopNoteKind
  color: DesktopNoteColor
  /** 窗口是否可见（编码在 bounds JSONB 中随云端同步） */
  visible: boolean
  /** 窗口位置和大小，仅设备本地保存 */
  bounds: DesktopNoteBounds
  createdAt: number
  updatedAt: number
  /** 软删除时间戳，null 表示活跃 */
  deletedAt: number | null
  sync: DesktopNoteSyncState
}

export interface DesktopNotePatch {
  noteId: string
  updates: Partial<Omit<DesktopNote, 'sync'>> & { sync?: Partial<DesktopNoteSyncState> }
  ifUnchanged?: { updatedAt: number | null }
}

/**
 * Hai 同步服务便签行结构
 */
export type DesktopNoteRow = SyncedNoteRow & { bounds: Partial<DesktopNoteBounds> }

/**
 * 同步结果
 */
export interface DesktopNotesSyncResult {
  pushed: number
  pulled: number
  syncedAt: number
}
