import { beforeEach, expect, it, vi } from 'vitest'
import { emptyLibrary, saveLocalNote } from '../src/lib/library'
import { readDevice, writeDevice } from '../src/lib/persistence'

const store = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), native: true }))
vi.mock('@h-ai/capacitor', () => ({ capacitor: { isNative: () => store.native } }))
vi.mock('../src/lib/native', () => ({ WorkspaceStorage: store }))

const note = saveLocalNote({ title: '旅行', color: 'sky', kind: 'todo', content: '- [ ] 车票' }, '')
const device = {
  provider: 'hai' as const,
  server: '',
  publicKey: '',
  account: null,
  local: { ...emptyLibrary, notes: [note] },
  accounts: { old: emptyLibrary },
}

const open = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('indexedDB', { open })
  store.native = true
  store.read.mockResolvedValue({ revision: 'empty' })
  store.save.mockResolvedValue({ revision: 'a:next' })
})

it('reads the verified native snapshot without reopening a broken WebView database', async () => {
  store.read.mockResolvedValue({ data: JSON.stringify(device) })
  expect(await readDevice()).toEqual(device)
  expect(open).not.toHaveBeenCalled()
})

it('does not replace a damaged workspace with stale IndexedDB data', async () => {
  store.read.mockRejectedValueOnce(new Error('checksum mismatch'))
  await expect(readDevice()).rejects.toThrow()
  store.read.mockResolvedValueOnce({ data: '{}' })
  await expect(readDevice()).rejects.toThrow()
  expect(open).not.toHaveBeenCalled()
  expect(store.save).not.toHaveBeenCalled()
})

it('only acknowledges a native save after it succeeds', async () => {
  await readDevice()
  store.save.mockRejectedValueOnce(new Error('full'))
  await expect(writeDevice(device)).rejects.toThrow('full')
  await writeDevice(device)
  expect(store.save).toHaveBeenLastCalledWith({ data: JSON.stringify(device), revision: 'empty' })
  await writeDevice(device)
  expect(store.save).toHaveBeenLastCalledWith({ data: JSON.stringify(device), revision: 'a:next' })
})

it('starts an empty native workspace without opening IndexedDB', async () => {
  expect(await readDevice()).toBeUndefined()
  expect(open).not.toHaveBeenCalled()
  expect(store.save).not.toHaveBeenCalled()
})
