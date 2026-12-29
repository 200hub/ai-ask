import type { DesktopNote, DesktopNotesSyncResult } from '$lib/types/desktop-note'
import type { SyncedNoteRow } from 'ai-ask-contract'
import { i18n } from 'ai-ask-shared/i18n'
import { mergeNoteFields, sameNoteValues, synchronizeNoteRows } from 'ai-ask-shared/note-sync'
import { watchSyncChanges } from 'ai-ask-shared/sync-watch'
import { getCloudConnection, getCloudWatcher } from './cloud-auth'
import { createDefaultDesktopNoteBounds } from './desktop-note-bounds'

/** 内容与可见状态参与跨设备同步，窗口位置只在本机保存。 */
export function noteToRow(note: DesktopNote, userId: string): SyncedNoteRow {
  return {
    id: note.id,
    user_id: userId,
    title: note.title,
    content: note.content,
    color: note.color,
    bounds: { visible: note.visible, ...(note.kind === 'todo' ? { kind: note.kind } : {}) },
    created_at: note.createdAt,
    updated_at: note.updatedAt,
    deleted_at: note.deletedAt,
  }
}

function rowToNote(row: SyncedNoteRow, existingLocal?: DesktopNote): DesktopNote {
  const bounds = existingLocal?.bounds ?? createDefaultDesktopNoteBounds()
  const kind = row.bounds.kind ?? existingLocal?.kind

  return {
    id: row.id,
    title: row.title,
    content: row.content,
    ...(kind ? { kind } : {}),
    color: row.color,
    // 远端有明确 visible 状态时使用远端值；否则保留本地状态或默认 true（新便签可见）
    visible: row.bounds.visible ?? existingLocal?.visible ?? true,
    bounds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    sync: {
      ...(existingLocal?.sync.ownerId ? { ownerId: existingLocal.sync.ownerId } : {}),
      dirty: false,
      lastSyncedAt: Date.now(),
    },
  }
}

/** 请求期间继续编辑时，让下一轮只提交尚未确认的改动，特别是远端隐藏后再次打开的操作。 */
export function rebaseDesktopEdit(before: DesktopNote, current: DesktopNote, incoming: DesktopNote, userId: string): DesktopNote {
  const base = noteToRow(before, userId)
  const local = noteToRow(current, userId)
  const remote = noteToRow(incoming, userId)
  if (remote.deleted_at !== null && (local.deleted_at !== null || sameNoteValues({ ...local, bounds: { ...local.bounds, visible: before.visible } }, base)))
    return incoming
  if (remote.deleted_at === null && local.deleted_at === null) {
    const merged = mergeNoteFields(base, local, remote)
    if (merged && incoming.updatedAt < Number.MAX_SAFE_INTEGER) {
      if (sameNoteValues(merged, remote))
        return incoming
      return {
        ...rowToNote(merged, current),
        updatedAt: Math.max(current.updatedAt, incoming.updatedAt + 1),
        sync: { ...current.sync, base: remote },
      }
    }
  }
  // 冲突仍交给统一的同步流程处理，确认副本上传前保留原始草稿。
  return { ...current, sync: { ...current.sync, base } }
}

export function mergeRemoteIntoLocal(
  localNotes: DesktopNote[],
  remoteRows: SyncedNoteRow[],
  afterPush = false,
): DesktopNote[] {
  const localMap = new Map(localNotes.map(note => [note.id, note]))
  for (const row of remoteRows) {
    const local = localMap.get(row.id)
    if (!local || (row.deleted_at !== null && local.deletedAt === null)) {
      localMap.set(row.id, rowToNote(row, local))
    }
    else if (local.deletedAt !== null && row.deleted_at === null) {
      continue
    }
    else if (row.updated_at > local.updatedAt || (afterPush && (local.sync.dirty || (row.updated_at === local.updatedAt && !sameNoteValues(noteToRow(local, row.user_id), row))))) {
      localMap.set(row.id, rowToNote(row, local))
    }
  }
  return Array.from(localMap.values())
}

export async function performFullSync(
  localNotes: DesktopNote[],
  expectedUserId: string,
  includeMarkdown = true,
): Promise<{ notes: DesktopNote[], result: DesktopNotesSyncResult }> {
  const connected = await getCloudConnection()
  if (connected.userId !== expectedUserId)
    throw new Error('Cloud identity changed during synchronization')
  const selected = localNotes.filter(note => includeMarkdown || note.kind === 'todo')
  const scope = (rows: SyncedNoteRow[]) => includeMarkdown ? rows : rows.filter(row => row.bounds.kind === 'todo')
  const dirty = selected.filter(note => note.sync.dirty).map(note => ({ row: noteToRow(note, expectedUserId), base: note.sync.base }))
  const { rows, pushed } = await synchronizeNoteRows(dirty, expectedUserId, async () => {
    const pulled = await connected.client.notes.list({})
    if (!pulled.success)
      throw new Error(pulled.error.message)
    return scope(pulled.data)
  }, async (notes) => {
    const response = await connected.client.notes.reconcile({ notes })
    if (!response.success)
      throw new Error(response.error.message)
    return scope(response.data)
  }, title => i18n.format('desktopNotes.sync.conflictCopy', { title: title || i18n.t('desktopNotes.untitled') }))
  return {
    notes: mergeRemoteIntoLocal(selected, rows, true),
    result: { pushed, pulled: rows.length, syncedAt: Date.now() },
  }
}

/** 定时、网络恢复和窗口聚焦共用同一同步入口。 */
export function subscribeToChanges(onChange: (changed?: boolean) => void, userId?: string): () => void {
  return watchSyncChanges(onChange, userId ? getCloudWatcher(userId) : undefined)
}
