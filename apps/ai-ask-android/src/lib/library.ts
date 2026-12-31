import type { SyncedNoteRow } from 'ai-ask-contract'
import type { PlatformConfigProfile } from 'ai-ask-shared/platform-config-sync'
import { NOTE_SYNC_LIMITS, noteRowSchema } from 'ai-ask-contract'
import { i18n } from 'ai-ask-shared/i18n'
import { mergeNoteFields, sameNoteValues, verifyNoteOwners } from 'ai-ask-shared/note-sync'
import { seedPlatformConfigProfile } from 'ai-ask-shared/platform-config-sync'
import { BUILT_IN_AI_PLATFORMS } from 'ai-ask-shared/platforms'

export type NoteKind = NonNullable<SyncedNoteRow['bounds']['kind']>
export type NoteColor = SyncedNoteRow['color']
export type NoteDraft = Pick<SyncedNoteRow, 'title' | 'content' | 'color'> & { kind: NoteKind, visible?: boolean }
export type LocalNote = SyncedNoteRow & { dirty: boolean, base?: SyncedNoteRow }
export type SyncProvider = 'supabase' | 'hai'

export interface SyncSettings {
  provider: SyncProvider
  server: string
  publicKey: string
}

/** 本机已确认的云端归属。凭据由 Android Keystore 持久化。 */
export interface Account {
  userId: string
  email: string
}

export interface Library {
  notes: LocalNote[]
  platformConfig: PlatformConfigProfile
  syncedAt: number | null
}

export interface DeviceLibrary extends SyncSettings {
  /** 只影响本机。旧版已登录设备沿用自动同步。 */
  syncEnabled?: boolean
  account: Account | null
  local: Library
  accounts: Record<string, Library>
}

export const emptyLibrary: Library = {
  notes: [],
  platformConfig: { platforms: BUILT_IN_AI_PLATFORMS, rows: [] },
  syncedAt: null,
}

/** 服务地址是归属的一部分，同名账号可在不同实例上拥有不同资料。 */
export function accountKey(device: DeviceLibrary): string | null {
  if (!device.account)
    return null
  const scope = `${device.server}#${device.account.userId}`
  return device.provider === 'supabase' ? `supabase:${scope}` : scope
}

export function currentLibrary(device: DeviceLibrary): Library {
  const key = accountKey(device)
  return key ? device.accounts[key] ?? emptyLibrary : device.local
}

export function updateLibrary(device: DeviceLibrary, update: (current: Library) => Library): DeviceLibrary {
  const key = accountKey(device)
  const updated = update(currentLibrary(device))
  return key ? { ...device, accounts: { ...device.accounts, [key]: updated } } : { ...device, local: updated }
}

/** 登录后在同一笔本机事务中归入未关联账号的便签。 */
export function attachAccount(device: DeviceLibrary, account: Account): DeviceLibrary {
  const active = { ...device, account }
  const key = accountKey(active)!
  const previous = active.accounts[key]
  const imported = device.local.notes.map(note => ({ ...note, user_id: account.userId, dirty: true }))
  return {
    ...active,
    local: { ...active.local, notes: [] },
    accounts: {
      ...active.accounts,
      [key]: {
        notes: [...previous?.notes ?? [], ...imported],
        platformConfig: previous?.platformConfig ?? seedPlatformConfigProfile(device.local.platformConfig.platforms),
        syncedAt: previous?.syncedAt ?? null,
      },
    },
  }
}

export function saveLocalNote(draft: NoteDraft, userId: string, existing?: LocalNote): LocalNote {
  const now = Date.now()
  const updatedAt = Math.max(now, (existing?.updated_at ?? -1) + 1)
  return {
    ...noteRowSchema.parse({
      id: existing?.id ?? crypto.randomUUID(),
      user_id: userId,
      title: draft.title.trim(),
      content: draft.content,
      color: draft.color,
      bounds: { visible: existing?.bounds.visible ?? draft.visible ?? true, kind: draft.kind },
      created_at: existing?.created_at ?? now,
      updated_at: updatedAt,
      deleted_at: null,
    }),
    dirty: true,
    base: existing && baseBeforeEdit(existing),
  }
}

export function baseBeforeEdit(note: LocalNote): SyncedNoteRow | undefined {
  return note.dirty ? note.base : noteRowSchema.parse(note)
}

/** 手机编辑器只修改这些字段；桌面的窗口显隐可以和手机编辑同时生效。 */
export function sameNoteDraft(left: SyncedNoteRow, right: SyncedNoteRow): boolean {
  return left.title === right.title && left.content === right.content && left.color === right.color
    && (left.bounds.kind ?? 'markdown') === (right.bounds.kind ?? 'markdown')
}

export function saveConflictCopy(note: SyncedNoteRow, userId: string): LocalNote {
  const title = i18n.format('desktopNotes.sync.conflictCopy', { title: note.title || i18n.t('desktopNotes.untitled') })
  const visible = note.bounds.kind === 'todo' && note.bounds.visible
  return saveLocalNote({ ...note, title: title.slice(0, NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH), kind: note.bounds.kind ?? 'markdown', visible }, userId)
}

/** 更新同步期间仍可编辑。较新的本地写入继续待同步，墓碑禁止旧设备复活记录。 */
export function mergeSyncedNotes(local: LocalNote[], remote: readonly SyncedNoteRow[], userId: string, sent?: readonly LocalNote[]): LocalNote[] {
  verifyNoteOwners(remote, userId)
  const notes = new Map(local.map(note => [note.id, note]))
  const snapshot = !sent || sent === local ? notes : new Map(sent.map(note => [note.id, note]))
  for (const row of remote) {
    const existing = notes.get(row.id)
    const before = snapshot.get(row.id)
    if (sent && existing?.dirty && existing !== before) {
      if (!before)
        continue
      if (existing.deleted_at !== null && row.deleted_at === null) {
        notes.set(row.id, { ...existing, base: noteRowSchema.parse(before) })
        continue
      }
      if (existing.deleted_at === null && !sameNoteValues(existing, row)) {
        // 编辑基于请求发出时的画面，回执到达后基于该画面合并，再补传新写入。
        const merged = row.deleted_at === null && mergeNoteFields(before, existing, row)
        if (merged && !sameNoteValues(merged, row) && row.updated_at < Number.MAX_SAFE_INTEGER) {
          notes.set(row.id, { ...merged, dirty: true, base: noteRowSchema.parse(row), updated_at: Math.max(existing.updated_at, row.updated_at + 1) })
          continue
        }
        if (!merged || !sameNoteValues(merged, row)) {
          const copy = saveConflictCopy(existing, userId)
          notes.set(copy.id, copy)
        }
      }
    }
    else if (existing && row.deleted_at === null && (existing.deleted_at !== null || (existing.updated_at > row.updated_at && !(sent && existing === before && existing.dirty)))) {
      continue
    }
    // 未变化的快照沿用原引用，避免重新解析整库待办和跨桥发送小组件摘要。
    if (!existing || existing.dirty || existing.updated_at !== row.updated_at || existing.created_at !== row.created_at
      || existing.deleted_at !== row.deleted_at || !sameNoteValues(existing, row)) {
      notes.set(row.id, { ...row, dirty: false })
    }
  }
  return notes.size === local.length && local.every(note => notes.get(note.id) === note) ? local : [...notes.values()]
}
