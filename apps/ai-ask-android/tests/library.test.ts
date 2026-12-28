import type { SyncedNoteRow } from 'ai-ask-contract'
import type { DeviceLibrary, LocalNote } from '../src/lib/library'
import { mergePlatformConfigRows, recordPlatformConfigChanges } from 'ai-ask-shared/platform-config-sync'
import { describe, expect, it } from 'vitest'
import { accountKey, attachAccount, currentLibrary, emptyLibrary, mergeSyncedNotes, saveLocalNote } from '../src/lib/library'

const draft = { title: 'Todo', content: '- [ ] Task', color: 'mint', kind: 'todo' } as const

describe('android note sync', () => {
  it('keeps quick notes off the desktop and preserves an explicit desktop pin on later edits', () => {
    const quick = { ...draft, kind: 'markdown', visible: false, content: '# Quick' } as const
    const saved = saveLocalNote(quick, 'user')
    expect(saved).toMatchObject({ dirty: true, bounds: { kind: 'markdown', visible: false } })
    const pinned = { ...saved, bounds: { ...saved.bounds, visible: true } }
    expect(saveLocalNote(quick, 'user', pinned).bounds.visible).toBe(true)
  })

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

  it('reuses unchanged widget data without skipping a same-version edit or an acknowledgement', () => {
    const note = { ...saveLocalNote(draft, 'a'), dirty: false }
    const local = [note]
    expect(mergeSyncedNotes(local, [{ ...note }], 'a', local)).toBe(local)
    expect(mergeSyncedNotes(local, [{ ...note, title: '云端' }], 'a', local)[0].title).toBe('云端')
    const pending = [{ ...note, dirty: true }]
    expect(mergeSyncedNotes(pending, [note], 'a', pending)[0].dirty).toBe(false)
  })

  it('rejects a response belonging to a different account', () => {
    expect(() => mergeSyncedNotes([], [saveLocalNote(draft, 'b')], 'a')).toThrow('Sync response owner mismatch')
  })

  it.each([null, 500])('preserves both sides of an in-flight edit when the remote version changed or was deleted (%s)', (deletedAt) => {
    const before = saveLocalNote(draft, 'a')
    const edited = { ...before, content: '- [ ] 手机草稿', updated_at: before.updated_at + 1 }
    const remote = { ...before, content: '- [ ] 桌面版本', deleted_at: deletedAt }
    const merged = mergeSyncedNotes([edited], [remote], 'a', [before])
    expect(merged.find(note => note.id === before.id)).toMatchObject({ content: remote.content, deleted_at: deletedAt, dirty: false })
    expect(merged.find(note => note.id !== before.id)).toMatchObject({ content: edited.content, deleted_at: null, dirty: true, user_id: 'a' })
  })

  it('keeps a pending platform deletion when an older request returns an active row from a faster clock', () => {
    const platform = { id: 'custom-test', name: 'Test', url: 'https://example.test', icon: '', sortOrder: 1, enabled: true, isCustom: true }
    const added = recordPlatformConfigChanges({ platforms: [], rows: [] }, [platform], 10)
    const removed = recordPlatformConfigChanges(added, [], 20)
    expect(mergePlatformConfigRows(removed, [{ ...added.rows[0], updatedAt: 100 }])).toEqual(removed)
  })
})
