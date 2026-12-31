import type { DeviceLibrary, Library } from '../src/lib/library'
import { capacitor } from '@h-ai/capacitor'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CloudService } from '../src/lib/cloud'
import { attachAccount, emptyLibrary, saveLocalNote } from '../src/lib/library'
import { readDevice, writeDevice } from '../src/lib/persistence'
import { hostWidgetSync, prepareWidgetAction, syncWidget } from '../src/lib/widgetSync'
import { Workspace } from '../src/lib/workspace.svelte'

vi.hoisted(() => {
  vi.stubEnv('PUBLIC_SUPABASE_URL', '')
  vi.stubEnv('PUBLIC_API_BASE', 'https://sync.example.test')
})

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
  vi.mocked(writeDevice).mockClear()
  vi.mocked(readDevice).mockResolvedValue(attachAccount({ ...local, local: { ...emptyLibrary, notes: [original] } }, account))
  vi.spyOn(CloudService.prototype, 'hasCredentials').mockResolvedValue(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubWidgetLocks(mainRunning: boolean) {
  type Run = (lock: object | null) => Promise<void>
  const request = (_: string, options: Run | LockOptions, run: Run) => typeof options === 'function'
    ? options({})
    : run(mainRunning ? null : {})
  vi.stubGlobal('navigator', { locks: { request } })
}

it('pauses local and widget sync across restarts, then sends queued tasks and platform changes together', async () => {
  const request = vi.spyOn(CloudService.prototype, 'synchronize').mockResolvedValue({ notes: [], platforms: [], platformError: '' })
  const workspace = new Workspace()
  await workspace.initialize()
  expect(workspace.syncEnabled).toBe(true)
  await workspace.setSyncEnabled(false)
  await workspace.changeTask(original, { action: 'add', text: '离线修改' }, workspace.scope)
  await workspace.addPlatform('平台', 'https://platform.example.test')
  vi.mocked(readDevice).mockResolvedValue(vi.mocked(writeDevice).mock.calls.at(-1)![0])
  const widget = new Workspace()
  await widget.initialize(true)
  expect(widget.syncEnabled).toBe(false)
  await widget.syncForWidget(widget.scope!)
  await workspace.sync()
  expect(workspace.watchChanges()).toBeUndefined()
  expect(request).not.toHaveBeenCalled()
  await workspace.setSyncEnabled(true)
  await workspace.sync()
  expect(request).toHaveBeenCalledOnce()
  const snapshot = request.mock.calls[0][2]
  expect(snapshot.notes[0].content).toContain('离线修改')
  expect(snapshot.platformConfig.platforms.at(-1)?.name).toBe('平台')
})

it('ignores a saved custom endpoint and clears its credentials without sending them', async () => {
  vi.mocked(readDevice).mockResolvedValue(attachAccount({ ...local, server: 'https://old.example.test' }, account))
  const clear = vi.spyOn(CloudService.prototype, 'clearCredentials').mockResolvedValue(undefined)
  const logout = vi.spyOn(CloudService.prototype, 'signOut')
  const workspace = new Workspace()
  await workspace.initialize()
  expect(workspace.server).toBe(local.server)
  expect(workspace.account).toBeNull()
  expect(clear).toHaveBeenCalledOnce()
  expect(logout).not.toHaveBeenCalled()
})

it('reports missing credentials on startup without discarding the account library', async () => {
  vi.mocked(CloudService.prototype.hasCredentials).mockResolvedValue(false)
  const workspace = new Workspace()
  await workspace.initialize()
  expect(workspace.account).toBeNull()
  expect(workspace.syncError).toBeTruthy()
  expect(workspace.library.notes).toEqual([])
  const saved = vi.mocked(writeDevice).mock.calls.at(-1)![0]
  expect(saved.accounts[`${local.server}#${account.userId}`].notes).toEqual([original])
})

it('saves a tap immediately, queues sync and rejects stale or foreign taps', async () => {
  const workspace = new Workspace()
  await workspace.initialize()
  const schedule = vi.spyOn(workspace, 'scheduleSync').mockImplementation(() => {})
  const opened = workspace.library.notes[0]
  await expect(workspace.toggleTask(opened, 0, null)).rejects.toThrow('android.sync.accountChanged')
  vi.mocked(writeDevice).mockRejectedValueOnce(new Error('full'))
  await expect(workspace.toggleTask(opened, 0, workspace.scope)).rejects.toThrow('full')
  expect(workspace.library.notes[0]).toBe(opened)
  expect(schedule).not.toHaveBeenCalled()
  await workspace.toggleTask(opened, 0, workspace.scope)
  expect(workspace.library.notes[0]).toMatchObject({ content: '- [x] 原始任务', dirty: true })
  expect(schedule).toHaveBeenCalledWith(true)
  await expect(workspace.toggleTask(opened, 0, workspace.scope)).rejects.toThrow('android.notes.changed')
  expect(workspace.library.notes).toHaveLength(1)
})

it('refreshes a widget after an app toggle and adds an unchecked task without opening a cloud session', async () => {
  const widget = new Workspace()
  await widget.initialize(true)
  const previous = widget.library.notes[0]
  const checked = { ...previous, content: '- [x] 原始任务', updated_at: previous.updated_at + 1 }
  vi.mocked(readDevice).mockResolvedValue(attachAccount({ ...local, local: { ...emptyLibrary, notes: [checked] } }, account))
  await widget.refreshFromDevice()
  await expect(widget.toggleTask(previous, 0, widget.scope)).rejects.toThrow('android.notes.changed')
  await widget.changeTask(widget.library.notes[0], { action: 'add', text: '桌面新增' }, widget.scope)
  expect(widget.library.notes[0].content).toBe('- [x] 原始任务\n- [ ] 桌面新增')
  expect(CloudService.prototype.hasCredentials).not.toHaveBeenCalled()
})

it('waits for a cold widget refresh to commit the latest Todo and does not start automatic sync', async () => {
  const widget = new Workspace()
  await widget.initialize(true)
  const remote = { ...original, content: '- [ ] 最新任务', updated_at: original.updated_at + 1 }
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const request = vi.spyOn(CloudService.prototype, 'synchronize').mockImplementation(async () => {
    await wait
    return { notes: [remote], platforms: [], platformError: '' }
  })
  const ready = vi.fn()
  const pending = widget.syncForWidget(widget.scope!).then(ready)
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
  expect(ready).not.toHaveBeenCalled()
  expect(widget.library.notes[0].content).toBe(original.content)
  release()
  await pending
  expect(ready).toHaveBeenCalledOnce()
  expect(widget.library.notes[0].content).toBe(remote.content)
  expect(writeDevice).toHaveBeenCalledOnce()
  widget.scheduleSync()
  expect(request).toHaveBeenCalledOnce()
})

it('does not allow widget edits after a failed sync, a missing credential or an account change', async () => {
  const widget = new Workspace()
  await widget.initialize(true)
  const owner = widget.scope!
  const request = vi.spyOn(CloudService.prototype, 'synchronize').mockRejectedValue(new Error('offline'))
  await expect(widget.syncForWidget('other')).rejects.toThrow('android.sync.accountChanged')
  expect(request).not.toHaveBeenCalled()
  await expect(widget.syncForWidget(owner)).rejects.toThrow('android.notes.widgetSyncFailed')
  expect(widget.library.notes[0].content).toBe(original.content)
  expect(writeDevice).not.toHaveBeenCalled()
  vi.mocked(CloudService.prototype.hasCredentials).mockResolvedValue(false)
  await expect(widget.syncForWidget(owner)).rejects.toThrow('android.sync.sessionExpired')
  expect(request).toHaveBeenCalledOnce()
  expect(widget.account).toBeNull()
  expect(vi.mocked(writeDevice).mock.calls.at(-1)![0].accounts[owner].notes).toEqual([original])
})

it('waits for a fresh request behind an in-flight sync and rejects a failed local commit', async () => {
  const workspace = new Workspace()
  await workspace.initialize()
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const send = vi.spyOn(CloudService.prototype, 'synchronize').mockImplementation(async () => {
    await wait
    return { notes: [original], platforms: [], platformError: '' }
  })
  const first = workspace.sync()
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  const refresh = workspace.syncForWidget(workspace.scope!)
  expect(send).toHaveBeenCalledOnce()
  release()
  await Promise.all([first, refresh])
  expect(send).toHaveBeenCalledTimes(2)
  vi.mocked(writeDevice).mockRejectedValueOnce(new Error('disk full'))
  await expect(workspace.syncForWidget(workspace.scope!)).rejects.toThrow('android.notes.widgetSyncFailed')
})

it('requests sync from the running app and re-reads committed data before editing', async () => {
  stubWidgetLocks(true)
  const main = new Workspace()
  const widget = new Workspace()
  await main.initialize()
  await widget.initialize(true)
  vi.spyOn(capacitor, 'isNative').mockReturnValue(true)
  const sync = vi.spyOn(main, 'syncForWidget')
  const standalone = vi.spyOn(widget, 'syncForWidget')
  const remote = { ...original, content: '- [ ] 最新任务', updated_at: original.updated_at + 1 }
  const send = vi.spyOn(CloudService.prototype, 'synchronize')
    .mockResolvedValueOnce({ notes: [remote], platforms: [], platformError: '' })
    .mockRejectedValueOnce(new Error('offline'))
  vi.mocked(writeDevice).mockImplementationOnce(async (data) => {
    vi.mocked(readDevice).mockResolvedValue(data)
  })
  const stop = hostWidgetSync(main, async () => {})
  try {
    const target = { owner: widget.scope!, action: 'add', id: original.id, index: 0, version: original.updated_at } as const
    await expect(prepareWidgetAction(widget, target)).resolves.toMatchObject({ version: remote.updated_at })
    expect(widget.library.notes[0].content).toBe(remote.content)
    await syncWidget(widget, target.owner, true)
    expect(send).toHaveBeenCalledOnce()
    await expect(prepareWidgetAction(widget, target)).rejects.toThrow('android.notes.widgetSyncFailed')
    expect(send).toHaveBeenCalledTimes(2)
    expect(sync).toHaveBeenCalledTimes(3)
    expect(standalone).not.toHaveBeenCalled()
  }
  finally {
    stop?.()
  }
})

it.each(['edit', 'toggle', 'add', 'refresh'] as const)('checks the latest list before widget %s', async (action) => {
  stubWidgetLocks(false)
  const widget = new Workspace()
  await widget.initialize(true)
  const remote = { ...original, content: '- [ ] 新插入的任务\n- [ ] 原始任务', updated_at: original.updated_at + 1 }
  const send = vi.spyOn(CloudService.prototype, 'synchronize').mockResolvedValue({ notes: [remote], platforms: [], platformError: '' })
  const target = { owner: widget.scope!, action, id: original.id, index: 0, version: original.updated_at }
  const result = prepareWidgetAction(widget, target)
  if (action === 'add')
    await expect(result).resolves.toMatchObject({ action, version: remote.updated_at })
  else if (action === 'refresh')
    await expect(result).resolves.toEqual(target)
  else
    await expect(result).rejects.toThrow('android.notes.changed')
  expect(send).toHaveBeenCalledOnce()
  expect(widget.library.notes[0].content).toBe(remote.content)
  expect(widget.library.notes[0].dirty).toBe(false)
})

it('keeps unlinked widget notes editable offline without a login or network request', async () => {
  vi.mocked(readDevice).mockResolvedValue({ ...local, local: { ...emptyLibrary, notes: [original] } })
  const widget = new Workspace()
  await widget.initialize(true)
  const send = vi.spyOn(CloudService.prototype, 'synchronize')
  const target = { owner: '', action: 'edit', id: original.id, index: 0, version: original.updated_at } as const
  await expect(prepareWidgetAction(widget, target)).resolves.toEqual(target)
  expect(send).not.toHaveBeenCalled()
  expect(CloudService.prototype.hasCredentials).not.toHaveBeenCalled()
})

it('does not replay an old widget click on another row after a concurrent reordering', async () => {
  const widget = new Workspace()
  await widget.initialize(true)
  const previous = widget.library.notes[0]
  const newer = { ...previous, content: '- [ ] 另一条\n- [x] 原始任务', updated_at: previous.updated_at + 1 }
  vi.mocked(readDevice).mockResolvedValue(attachAccount({ ...local, local: { ...emptyLibrary, notes: [newer] } }, account))
  vi.mocked(writeDevice).mockRejectedValueOnce({ code: 'STALE_WORKSPACE' })
  await expect(widget.toggleTask(previous, 0, widget.scope)).rejects.toThrow('android.notes.changed')
  expect(widget.library.notes[0].content).toBe(newer.content)
  expect(writeDevice).toHaveBeenCalledOnce()
})

it('adds, edits and removes just the requested widget task and rejects stale actions', async () => {
  const workspace = new Workspace()
  await workspace.initialize()
  const schedule = vi.spyOn(workspace, 'scheduleSync').mockImplementation(() => {})
  const current = () => workspace.library.notes[0]
  const opened = current()
  await workspace.changeTask(opened, { action: 'add', text: '取票' }, workspace.scope)
  expect(current().content).toBe('- [ ] 原始任务\n- [ ] 取票')
  await expect(workspace.changeTask(opened, { action: 'delete', index: 0 }, workspace.scope)).rejects.toThrow('android.notes.changed')
  await expect(workspace.changeTask(current(), { action: 'delete', index: 1 }, null)).rejects.toThrow('android.sync.accountChanged')
  await workspace.changeTask(current(), { action: 'edit', index: 1, text: '取车票' }, workspace.scope)
  expect(current().content).toContain('- [ ] 取车票')
  await workspace.changeTask(current(), { action: 'delete', index: 1 }, workspace.scope)
  expect(current().content).toBe(opened.content)
  expect(schedule).toHaveBeenCalledTimes(3)
  expect(workspace.library.notes).toHaveLength(1)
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

it('holds a queued edit if connectivity drops before the first sync completes', async () => {
  const workspace = new Workspace()
  await workspace.initialize()
  const network = { onLine: true }
  vi.stubGlobal('navigator', network)
  try {
    const send = vi.spyOn(CloudService.prototype, 'synchronize').mockImplementationOnce(async () => {
      await workspace.toggleTask(workspace.library.notes[0], 0, workspace.scope)
      network.onLine = false
      throw new Error('offline')
    }).mockResolvedValue({ notes: [], platforms: [], platformError: '' })
    await workspace.sync()
    expect(send).toHaveBeenCalledOnce()
    expect(workspace.library.notes[0]).toMatchObject({ dirty: true, content: '- [x] 原始任务' })
    network.onLine = true
    workspace.scheduleSync(true)
    await workspace.sync()
    expect(send).toHaveBeenCalledTimes(2)
  }
  finally {
    vi.unstubAllGlobals()
  }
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

it('merges a desktop title received while the phone editor is open with the saved Todo', async () => {
  const remote = { ...original, title: '桌面标题', updated_at: original.updated_at + 1 }
  vi.spyOn(CloudService.prototype, 'synchronize').mockResolvedValue({ notes: [remote], platforms: [], platformError: '' })
  const workspace = new Workspace()
  await workspace.initialize()
  await workspace.sync()
  vi.spyOn(workspace, 'scheduleSync').mockImplementation(() => {})
  await workspace.saveNote({ ...draft, content: '- [x] 原始任务' }, workspace.scope, original)
  expect(workspace.library.notes).toHaveLength(1)
  expect(workspace.library.notes[0]).toMatchObject({
    id: original.id,
    title: remote.title,
    content: '- [x] 原始任务',
    dirty: true,
    base: { title: remote.title, content: original.content },
  })
})

it.each([false, true])('keeps an open draft as a separate note on conflict (deleted = %s)', async (deleted) => {
  const remote = { ...original, content: '- [ ] 桌面稿', deleted_at: deleted ? 1 : null }
  vi.spyOn(CloudService.prototype, 'synchronize').mockResolvedValue({ notes: [remote], platforms: [], platformError: '' })
  const workspace = new Workspace()
  await workspace.initialize()
  await workspace.sync()
  vi.spyOn(workspace, 'scheduleSync').mockImplementation(() => {})
  await workspace.saveNote({ ...draft, content: '- [ ] 手机稿' }, workspace.scope, original)
  const [copy, saved] = workspace.library.notes
  expect(saved).toMatchObject({ id: original.id, content: remote.content, deleted_at: remote.deleted_at })
  expect(copy.id).not.toBe(original.id)
  expect(copy).toMatchObject({ content: '- [ ] 手机稿', dirty: true, deleted_at: null })
})

it.each([false, true])('returns the exact hidden Markdown copy after a concurrent edit or deletion (%s)', async (deleted) => {
  const opened = saveLocalNote({ ...draft, title: '原稿', content: '原稿', kind: 'markdown' }, account.userId)
  const remote = { ...opened, content: '桌面稿', deleted_at: deleted ? 1 : null }
  vi.mocked(readDevice).mockResolvedValue(attachAccount({ ...local, local: { ...emptyLibrary, notes: [remote] } }, account))
  const workspace = new Workspace()
  await workspace.initialize()
  vi.spyOn(workspace, 'scheduleSync').mockImplementation(() => {})
  const copy = await workspace.saveNoteVersion({ ...draft, kind: 'markdown', title: '手机稿', content: '手机稿', visible: false }, workspace.scope, opened)
  expect(copy).toMatchObject({ content: '手机稿', dirty: true, deleted_at: null, bounds: { visible: false } })
  expect(copy.id).not.toBe(opened.id)
  expect(workspace.library.notes).toEqual([copy, remote])
})

it('persists the active draft under its original account before session expiry', async () => {
  const workspace = new Workspace()
  await workspace.initialize()
  const scope = workspace.scope!
  vi.spyOn(workspace, 'scheduleSync').mockImplementation(() => {})
  workspace.beforeSessionExpiry = async () => {
    await workspace.saveNoteVersion({ ...draft, content: '未提交', kind: 'markdown', visible: false }, scope)
  }
  vi.spyOn(CloudService.prototype, 'synchronize').mockRejectedValue(new Error('Expired'))
  vi.mocked(CloudService.prototype.hasCredentials).mockResolvedValue(false)
  await workspace.sync()
  expect(workspace.scope).toBeNull()
  expect(workspace.library.notes).toHaveLength(0)
  const saved = vi.mocked(writeDevice).mock.calls.at(-1)![0]
  expect(saved.accounts[scope].notes[0]).toMatchObject({ content: '未提交', dirty: true })
})

it('keeps a checkbox change when a title blur and a swatch tap are queued together', async () => {
  const workspace = new Workspace()
  await workspace.initialize()
  vi.spyOn(workspace, 'scheduleSync').mockImplementation(() => {})
  const opened = workspace.library.notes[0]
  await Promise.all([
    workspace.toggleTask(opened, 0, workspace.scope),
    workspace.patchTodo(opened, { title: '明天' }, workspace.scope),
    workspace.patchTodo(opened, { color: 'sky' }, workspace.scope),
  ])
  expect(workspace.library.notes[0]).toMatchObject({ title: '明天', color: 'sky', content: '- [x] 原始任务' })
  await expect(workspace.patchTodo(opened, { title: '覆盖' }, workspace.scope)).rejects.toThrow('android.notes.conflict')
  await expect(workspace.patchTodo(opened, { color: 'mint' }, null)).rejects.toThrow('android.sync.accountChanged')
})
