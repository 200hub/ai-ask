import type { SyncedNoteRow } from 'ai-ask-contract'
import type { PlatformConfigProfile } from 'ai-ask-shared/platform-config-sync'
import { noteRowSchema } from 'ai-ask-contract'
import { seedPlatformConfigProfile } from 'ai-ask-shared/platform-config-sync'
import { BUILT_IN_AI_PLATFORMS } from 'ai-ask-shared/platforms'

export type NoteKind = NonNullable<SyncedNoteRow['bounds']['kind']>
export type NoteColor = SyncedNoteRow['color']
export type NoteDraft = Pick<SyncedNoteRow, 'title' | 'content' | 'color'> & { kind: NoteKind }
export type LocalNote = SyncedNoteRow & { dirty: boolean }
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
      bounds: { visible: existing?.bounds.visible ?? true, kind: draft.kind },
      created_at: existing?.created_at ?? now,
      updated_at: updatedAt,
      deleted_at: null,
    }),
    dirty: true,
  }
}

/** 更新同步期间仍可编辑。较新的本地写入继续待同步，墓碑禁止旧设备复活记录。 */
export function mergeSyncedNotes(local: readonly LocalNote[], remote: readonly SyncedNoteRow[], userId: string): LocalNote[] {
  const notes = new Map(local.map(note => [note.id, note]))
  for (const row of remote) {
    if (row.user_id !== userId)
      throw new Error('Sync response owner mismatch')
    const existing = notes.get(row.id)
    if (existing && row.deleted_at === null && (existing.deleted_at !== null || existing.updated_at > row.updated_at))
      continue
    notes.set(row.id, { ...row, dirty: false })
  }
  return [...notes.values()]
}
