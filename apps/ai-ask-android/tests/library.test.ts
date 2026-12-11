import type { SyncedNoteRow } from 'ai-ask-contract'
import type { DeviceLibrary, LocalNote } from '../src/lib/library'
import { describe, expect, it } from 'vitest'
import { accountKey, attachAccount, currentLibrary, emptyLibrary, mergeSyncedNotes, saveLocalNote } from '../src/lib/library'

const draft = { title: 'Todo', content: '- [ ] Task', color: 'mint', kind: 'todo' } as const

describe('android note sync', () => {
  it('moves offline notes into the first account and keeps profiles isolated by server and user', () => {
    const offline: DeviceLibrary = {
      server: 'https://sync.example.test/api/v1',
      provider: 'hai',
      publicKey: '',
      account: null,
      accounts: {},
      local: { ...emptyLibrary, notes: [saveLocalNote(draft, '')] },
    }
    const user = { email: 'android@example.test', userId: 'a' }
    const signedIn = attachAccount(offline, user)
    expect(signedIn.local.notes).toEqual([])
    expect(currentLibrary(signedIn).notes[0]).toMatchObject({ user_id: 'a', dirty: true, bounds: { kind: 'todo', visible: true } })
    const switched = attachAccount({ ...signedIn, server: 'https://second.example.test/api/v1' }, user)
    expect(accountKey(switched)).not.toBe(accountKey(signedIn))
    expect(currentLibrary(switched).notes).toEqual([])
    expect(currentLibrary(attachAccount(signedIn, { ...user, userId: 'b' })).notes).toEqual([])
  })

  it('preserves edits that occur during sync and accepts a newer server version or a tombstone', () => {
    const local = saveLocalNote(draft, 'a')
    const remote: SyncedNoteRow = { ...local, content: 'Old', updated_at: local.updated_at - 1 }
    expect(mergeSyncedNotes([local], [remote], 'a')).toEqual([local])
    const newer = { ...remote, updated_at: local.updated_at + 1 }
    expect(mergeSyncedNotes([local], [newer], 'a')).toEqual([{ ...newer, dirty: false }])
    const deleted = { ...remote, deleted_at: remote.updated_at }
    expect(mergeSyncedNotes([local], [deleted], 'a')).toEqual([{ ...deleted, dirty: false }])
    const pending: LocalNote = { ...local, deleted_at: local.updated_at }
    expect(mergeSyncedNotes([pending], [newer], 'a')).toEqual([pending])
  })

  it('rejects a response belonging to a different account', () => {
    expect(() => mergeSyncedNotes([], [saveLocalNote(draft, 'b')], 'a')).toThrow('Sync response owner mismatch')
  })
})
