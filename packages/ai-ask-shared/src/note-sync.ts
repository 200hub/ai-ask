import type { GuardedNoteWrite, SyncedNoteRow } from 'ai-ask-contract'
import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
import { mergeNoteFields, sameNoteValues } from './note-merge'

export { mergeNoteFields, sameNoteValues }

export function verifyNoteOwners(rows: readonly SyncedNoteRow[], owner: string): void {
  if (rows.some(row => row.user_id !== owner))
    throw new Error('Sync response owner mismatch')
}

export interface PendingNote {
  row: SyncedNoteRow
  base?: SyncedNoteRow
}

/** 同一离线版本在请求超时或重启后仍对应同一个副本。 */
async function conflictCopy(source: SyncedNoteRow, title: (value: string) => string): Promise<SyncedNoteRow> {
  const identity = [source.user_id, source.id, source.updated_at, source.title, source.content, source.color, source.bounds.kind ?? 'markdown', source.bounds.visible ?? true]
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(identity)))
  const id = `conflict-${Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')}`
  const bounds = source.bounds.kind === 'todo' ? source.bounds : { ...source.bounds, visible: false }
  return { ...source, id, bounds, title: title(source.title).slice(0, NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH), created_at: source.updated_at, deleted_at: null }
}

async function planNote({ row, base }: PendingNote, remote: SyncedNoteRow | undefined, title: (value: string) => string) {
  if (!remote)
    return { write: { ...row, expected_updated_at: null } }
  if (sameNoteValues(row, remote) || (row.deleted_at !== null && remote.deleted_at !== null))
    return {}
  if (remote.deleted_at !== null)
    return !base || !sameNoteValues(row, base) ? { copy: await conflictCopy(row, title) } : {}

  let merged = row
  let copy: SyncedNoteRow | undefined
  if (row.deleted_at !== null) {
    if (base ? !sameNoteValues(base, remote) : !sameNoteValues({ ...row, deleted_at: null }, remote))
      copy = await conflictCopy(remote, title)
  }
  else {
    const resolved = base && mergeNoteFields(base, row, remote)
    if (!resolved)
      return { copy: await conflictCopy(row, title) }
    if (sameNoteValues(resolved, remote))
      return {}
    merged = resolved
  }
  const version = Math.max(row.updated_at, remote.updated_at + 1)
  if (!Number.isSafeInteger(version))
    throw new TypeError('Note version exhausted')
  return { copy, write: { ...merged, updated_at: version, expected_updated_at: remote.updated_at } }
}

/** 先读账号快照，再按读到的版本写入。拒绝过时写入后用最新快照重算，拥塞或断网时保留原始草稿。 */
export async function synchronizeNoteRows(
  pending: readonly PendingNote[],
  owner: string,
  list: () => Promise<SyncedNoteRow[]>,
  push: (writes: GuardedNoteWrite[]) => Promise<SyncedNoteRow[]>,
  title: (value: string) => string,
): Promise<{ rows: SyncedNoteRow[], pushed: number }> {
  let rows = await list()
  verifyNoteOwners(rows, owner)
  let remaining = [...pending]
  const written = new Set<string>()
  const byId = () => new Map(rows.map(row => [row.id, row]))
  let current = byId()

  async function send(writes: GuardedNoteWrite[]) {
    for (let i = 0; i < writes.length; i += NOTE_SYNC_LIMITS.BATCH_SIZE) {
      const batch = writes.slice(i, i + NOTE_SYNC_LIMITS.BATCH_SIZE)
      rows = await push(batch)
      verifyNoteOwners(rows, owner)
      current = byId()
      for (const write of batch) {
        if (!current.has(write.id))
          throw new Error('Cloud did not acknowledge the note version')
        written.add(write.id)
      }
    }
  }
  for (let attempt = 0; remaining.length && attempt < 4; attempt++) {
    const plans = await Promise.all(remaining.map(note => planNote(note, current.get(note.row.id), title)))
    const copies = new Map<string, GuardedNoteWrite>()
    for (const { copy } of plans) {
      if (copy && !current.has(copy.id))
        copies.set(copy.id, { ...copy, expected_updated_at: null })
    }
    // 先确认副本存在，再发布删除。任一批失败都能从持久化的原始草稿恢复。
    await send([...copies.values()])
    await send(plans.flatMap(plan => plan.write ? [plan.write] : []))
    remaining = remaining.filter((_, i) => {
      const write = plans[i].write
      return write && !sameNoteValues(write, current.get(write.id)!)
    })
  }
  if (remaining.length)
    throw new Error('Concurrent note changes are still pending')
  return { rows, pushed: written.size }
}
