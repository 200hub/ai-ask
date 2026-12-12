import type { SyncedNoteRow } from 'ai-ask-contract'
import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'

export function verifyNoteOwners(rows: readonly SyncedNoteRow[], owner: string): void {
  if (rows.some(row => row.user_id !== owner))
    throw new Error('Sync response owner mismatch')
}

/** 两种后端均返回账号的完整便签快照。每批写入都须有回执，失败时由调用方保留本机待同步数据。 */
export async function pushNoteBatches(
  pending: readonly SyncedNoteRow[],
  owner: string,
  push: (batch: SyncedNoteRow[]) => Promise<SyncedNoteRow[]>,
): Promise<SyncedNoteRow[]> {
  let rows: SyncedNoteRow[] = []
  for (let start = 0; start < pending.length; start += NOTE_SYNC_LIMITS.BATCH_SIZE) {
    const batch = pending.slice(start, start + NOTE_SYNC_LIMITS.BATCH_SIZE)
    rows = await push(batch)
    verifyNoteOwners(rows, owner)
    const confirmed = new Map(rows.map(row => [row.id, row]))
    for (const sent of batch) {
      const row = confirmed.get(sent.id)
      if (!row || (row.deleted_at === null && (sent.deleted_at !== null || row.updated_at < sent.updated_at)))
        throw new Error('Cloud did not acknowledge the note version')
    }
  }
  return rows
}
