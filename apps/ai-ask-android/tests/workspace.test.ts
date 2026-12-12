import type { DeviceLibrary, Library } from '../src/lib/library'
import { beforeEach, expect, it, vi } from 'vitest'
import { CloudService } from '../src/lib/cloud'
import { attachAccount, emptyLibrary, saveLocalNote } from '../src/lib/library'
import { readDevice } from '../src/lib/persistence'
import { Workspace } from '../src/lib/workspace.svelte'

vi.mock('@h-ai/capacitor', () => ({
  capacitor: { init: async () => ({ success: true }), isNative: () => false },
}))
vi.mock('../src/lib/persistence', () => ({ readDevice: vi.fn(), writeDevice: vi.fn() }))

const account = { userId: 'a', email: 'a@example.test' }
const draft = { kind: 'todo', title: '待办', color: 'mint', content: '- [ ] 原始任务' } as const
const original = saveLocalNote(draft, account.userId)
const local: DeviceLibrary = { provider: 'hai', server: 'https://sync.example.test', publicKey: '', account: null, local: emptyLibrary, accounts: {} }

beforeEach(() => {
  vi.restoreAllMocks()
  vi.mocked(readDevice).mockResolvedValue(attachAccount({ ...local, local: { ...emptyLibrary, notes: [original] } }, account))
  vi.spyOn(CloudService.prototype, 'hasCredentials').mockResolvedValue(true)
})

it('uploads edits saved during a slow sync together, even when the response has a faster clock', async () => {
  let finish!: () => void
  const wait = new Promise<void>((resolve) => {
    finish = resolve
  })
  const sent: Library[] = []
  const future = original.updated_at + 60_000
  vi.spyOn(CloudService.prototype, 'synchronize').mockImplementation(async (_settings, _owner, library) => {
    sent.push(library)
    if (sent.length === 1) {
      await wait
      return { notes: [{ ...original, updated_at: future }], platforms: [], platformError: '' }
    }
    return { notes: library.notes, platforms: [], platformError: '' }
  })
  const workspace = new Workspace()
  await workspace.initialize()
  const syncing = workspace.sync()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  await workspace.saveNote({ ...draft, content: '- [x] 修改' }, workspace.scope, original)
  await workspace.saveNote({ ...draft, title: '新增' }, workspace.scope)
  workspace.scheduleSync()
  finish()
  await syncing
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1].notes.find(note => note.id === original.id)).toMatchObject({ content: '- [x] 修改', dirty: true })
  expect(sent[1].notes.find(note => note.id === original.id)!.updated_at).toBeGreaterThan(future)
  expect(workspace.library.notes.every(note => !note.dirty)).toBe(true)
})

it('protects a changed note from a stale editor even when both devices used the same timestamp', async () => {
  const remote = { ...original, content: '- [ ] 来自桌面' }
  vi.spyOn(CloudService.prototype, 'synchronize').mockResolvedValue({ notes: [remote], platforms: [], platformError: '' })
  const workspace = new Workspace()
  await workspace.initialize()
  await workspace.sync()
  await expect(workspace.saveNote(draft, workspace.scope, original)).rejects.toThrow('android.notes.conflict')
  await expect(workspace.deleteNote(original, workspace.scope)).rejects.toThrow('android.notes.conflict')
  expect(workspace.library.notes[0]).toMatchObject({ content: remote.content, deleted_at: null })
})
