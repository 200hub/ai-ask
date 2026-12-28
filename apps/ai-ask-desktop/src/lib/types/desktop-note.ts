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
import type { AppConfig } from './config'

export type DesktopNoteColor = SyncedNoteRow['color']
export type DesktopNoteKind = NonNullable<SyncedNoteRow['bounds']['kind']>

export interface QuickNotesScope extends Pick<AppConfig, 'theme' | 'locale'> {
  owner?: string | null
  enabled: boolean
  syncEnabled: boolean
  syncing: boolean
  syncFailed: boolean
}

export interface QuickNotePlacement {
  request: string
  owner: string | null
  id: string
  visible: boolean
}

/**
 * 逻辑像素位置和大小。带 monitor 时，位置相对于该显示器的工作区。
 * 新建便签未绑定 monitor 时，以主屏工作区为原点。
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
  /** 省略时按 Markdown 处理，与共享同步契约一致。 */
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
  /** 普通便签以编辑前看到的正文为准。冲突时由原生层在同一笔写入中另存草稿。 */
  edit?: {
    content: string
    title: string
    ownerId?: string
    copy: Omit<DesktopNote, 'content'>
  }
}

/**
 * 同步结果
 */
export interface DesktopNotesSyncResult {
  pushed: number
  pulled: number
  syncedAt: number
}
