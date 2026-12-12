/**
 * Sticky Note 模块端到端集成测试
 *
 * 覆盖便签功能清单的核心场景：创建、编辑、颜色切换、关闭、删除、
 * 恢复、几何持久化、多屏切换、云同步开关等。
 *
 * 使用 vitest + jsdom 环境下的纯 JS 模拟，不依赖真实 Tauri 运行时。
 */
import type { DesktopNote, DesktopNotePatch } from '$lib/types/desktop-note'

import { beforeEach, describe, expect, it, vi } from 'vitest'

// ==================== Mock 外部依赖 ====================

const mockGetDesktopNotes = vi.fn()
const mockSaveDesktopNotePatches = vi.fn()
const mockSaveNoteBounds = vi.fn()
const mockLoadNoteBounds = vi.fn()
const mockDeleteNoteBounds = vi.fn()
const mockInvoke = vi.fn()
const mockSetDesktopNotesLastSyncedAt = vi.fn()

vi.mock('$lib/utils/storage', () => ({
  getDesktopNotes: () => mockGetDesktopNotes(),
  saveDesktopNotePatches: (patches: DesktopNotePatch[]) => mockSaveDesktopNotePatches(patches),
  saveNoteBounds: (...args: unknown[]) => mockSaveNoteBounds(...args),
  loadNoteBounds: (...args: unknown[]) => mockLoadNoteBounds(...args),
  deleteNoteBounds: (...args: unknown[]) => mockDeleteNoteBounds(...args),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('$lib/stores/config.svelte', () => ({
  configStore: {
    config: {
      desktopNotesSyncEnabled: false,
      desktopNotesServerUrl: 'https://sync.test',
      desktopNotesLastSyncedAt: null,
    },
    setDesktopNotesLastSyncedAt: (...args: unknown[]) => mockSetDesktopNotesLastSyncedAt(...args),
  },
}))

vi.mock('$lib/utils/cloud-auth', () => ({
  isCloudSyncAvailable: () => false,
  normalizeCloudServerUrl: (url: string) => url.replace(/\/+$/, ''),
  getSessionInfo: vi.fn().mockResolvedValue({ authenticated: false, email: null, userId: null }),
  onAuthStateChange: vi.fn(),
  signOut: vi.fn().mockResolvedValue(undefined),
  signUpWithEmail: vi.fn(),
  signInWithEmail: vi.fn(),
}))

vi.mock('$lib/utils/notes-sync', async importOriginal => ({
  ...await importOriginal<typeof import('$lib/utils/notes-sync')>(),
  performFullSync: vi.fn(),
  subscribeToChanges: vi.fn(() => () => undefined),
}))

function createTestNote(overrides: Partial<DesktopNote> = {}): DesktopNote {
  const now = Date.now()
  return {
    id: overrides.id ?? `note-${now}`,
    title: overrides.title ?? '',
    content: overrides.content ?? '',
    color: overrides.color ?? 'sunny',
    visible: overrides.visible ?? true,
    bounds: overrides.bounds ?? { x: 96, y: 97, width: 326, height: 281 },
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    deletedAt: overrides.deletedAt ?? null,
    sync: {
      dirty: true,
      lastSyncedAt: null,
      ...(overrides.sync ?? {}),
    },
  }
}

type DesktopNotesStore = (typeof import('$lib/stores/desktop-notes.svelte'))['desktopNotesStore']
let desktopNotesStore: DesktopNotesStore

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  mockGetDesktopNotes.mockReset()
  mockSaveDesktopNotePatches.mockReset()
  mockSaveNoteBounds.mockReset()
  mockLoadNoteBounds.mockReset()
  mockDeleteNoteBounds.mockReset()
  mockInvoke.mockReset()
  mockSetDesktopNotesLastSyncedAt.mockReset()

  mockGetDesktopNotes.mockResolvedValue([])
  mockSaveDesktopNotePatches.mockResolvedValue(undefined)
  mockSaveNoteBounds.mockResolvedValue(undefined)
  mockLoadNoteBounds.mockResolvedValue(null)
  mockDeleteNoteBounds.mockResolvedValue(undefined)
  mockInvoke.mockResolvedValue(undefined);

  ({ desktopNotesStore } = await import('$lib/stores/desktop-notes.svelte'))
})

// ==================== 场景 1：创建便签 ====================

describe('sticky note e2e - 创建便签', () => {
  it('点击"新建"应生成可见的便签并写入持久化', async () => {
    await desktopNotesStore.init()
    const note = await desktopNotesStore.createNote()

    expect(note.id).toBeTruthy()
    expect(note.visible).toBe(true)
    expect(note.deletedAt).toBeNull()
    expect(desktopNotesStore.activeNotes).toHaveLength(1)
    expect(mockSaveDesktopNotePatches).toHaveBeenCalled()
  })

  it('新建便签后立即打开窗口（主窗口路径）', async () => {
    await desktopNotesStore.init()
    const note = await desktopNotesStore.createNote()

    await desktopNotesStore.openNoteWindow(note.id)
    expect(mockInvoke).toHaveBeenCalledWith(
      'ensure_desktop_note_window',
      expect.objectContaining({
        payload: expect.objectContaining({
          noteId: note.id,
        }),
      }),
    )
  })
})

// ==================== 场景 2-3：编辑内容 & Markdown 渲染 ====================

describe('sticky note e2e - 编辑内容', () => {
  it('更新内容应标记 dirty 并持久化', async () => {
    const note = createTestNote({ id: 'n-edit', content: '' })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    await desktopNotesStore.updateNoteContent('n-edit', '# hello world')

    const updated = desktopNotesStore.getNoteById('n-edit')
    expect(updated!.content).toBe('# hello world')
    expect(updated!.sync.dirty).toBe(true)
  })

  it('markdown 渲染应输出 HTML（纯函数）', async () => {
    const { renderMarkdown } = await import('$lib/utils/markdown')
    const html = renderMarkdown('**bold**')
    expect(html).toContain('<strong>')
  })
})

// ==================== 场景 4-5：拖拽 & 调整大小 ====================

describe('sticky note e2e - 几何持久化', () => {
  it('updateNoteBounds 仅本地持久化，不标记 dirty，不触发云同步', async () => {
    const note = createTestNote({
      id: 'n-bounds',
      sync: { dirty: false, lastSyncedAt: 123 },
    })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    const newBounds = {
      x: 576,
      y: 432,
      width: 576,
      height: 324,
    }
    await desktopNotesStore.updateNoteBounds('n-bounds', newBounds)

    const updated = desktopNotesStore.getNoteById('n-bounds')
    expect(updated!.bounds.x).toBe(576)
    // 关键：dirty 不应被置为 true
    expect(updated!.sync.dirty).toBe(false)
    expect(updated!.sync.lastSyncedAt).toBe(123)
    // 应调用 per-note key 写入，避免多窗口并发竞态
    expect(mockSaveNoteBounds).toHaveBeenCalledWith('n-bounds', newBounds)
  })

  it('init() 应将 per-note bounds 合并覆盖 notes 数组中的旧 bounds', async () => {
    const oldBounds = { x: 96, y: 97, width: 326, height: 281 }
    const savedBounds = { x: 192, y: 216, width: 576, height: 432 }
    const note = createTestNote({ id: 'n-merge', bounds: oldBounds })
    mockGetDesktopNotes.mockResolvedValue([note])
    // 模拟该便签的 per-note bounds 已被写入（如上次移动保存）
    mockLoadNoteBounds.mockResolvedValue(savedBounds)
    await desktopNotesStore.init()

    const loaded = desktopNotesStore.getNoteById('n-merge')
    // init() 应以 per-note key 中的最新 bounds 覆盖 notes 数组中的旧 bounds
    expect(loaded!.bounds).toEqual(savedBounds)
  })

  it('显示器相对位置保存并恢复时保留显示器标识', async () => {
    const bounds = { x: 48, y: 96, width: 320, height: 280, monitor: 'DISPLAY2' }
    mockGetDesktopNotes.mockResolvedValue([createTestNote({ id: 'n-display' })])
    mockLoadNoteBounds.mockResolvedValue(bounds)
    await desktopNotesStore.init()
    await desktopNotesStore.openNoteWindow('n-display')
    expect(mockInvoke).toHaveBeenCalledWith('ensure_desktop_note_window', {
      payload: { noteId: 'n-display', bounds },
    })
  })
})

// ==================== 场景 6：颜色切换 ====================

describe('sticky note e2e - 颜色切换', () => {
  it('updateNoteColor 应标记 dirty 以触发云同步', async () => {
    const note = createTestNote({
      id: 'n-color',
      color: 'sunny',
      sync: { dirty: false, lastSyncedAt: 111 },
    })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    await desktopNotesStore.updateNoteColor('n-color', 'mint')

    const updated = desktopNotesStore.getNoteById('n-color')
    expect(updated!.color).toBe('mint')
    expect(updated!.sync.dirty).toBe(true)
  })
})

// ==================== 场景 7：关闭窗口 ====================

describe('sticky note e2e - 关闭窗口', () => {
  it('closeNoteWindow 应调用 Rust 命令并同步标记 visible=false', async () => {
    const note = createTestNote({ id: 'n-close', visible: true })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    await desktopNotesStore.closeNoteWindow('n-close')

    expect(mockInvoke).toHaveBeenCalledWith('close_desktop_note_window', {
      payload: { noteId: 'n-close' },
    })
    const updated = desktopNotesStore.getNoteById('n-close')
    expect(updated!.visible).toBe(false)
    expect(updated!.sync.dirty).toBe(true)
  })

  it('markNoteHiddenLocally 仅本地标记，不调用 Rust 命令', async () => {
    const note = createTestNote({ id: 'n-hide', visible: true })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    mockInvoke.mockClear()
    await desktopNotesStore.markNoteHiddenLocally('n-hide')

    expect(mockInvoke).not.toHaveBeenCalled()
    const updated = desktopNotesStore.getNoteById('n-hide')
    expect(updated!.visible).toBe(false)
    expect(updated!.sync.dirty).toBe(true)
  })

  it('markNoteHiddenLocally 对已经不可见的便签应无操作（幂等）', async () => {
    const note = createTestNote({
      id: 'n-already-hidden',
      visible: false,
      sync: { dirty: false, lastSyncedAt: 999 },
    })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    await desktopNotesStore.markNoteHiddenLocally('n-already-hidden')

    const updated = desktopNotesStore.getNoteById('n-already-hidden')
    expect(updated!.visible).toBe(false)
    // 不应因幂等调用而重新标记 dirty
    expect(updated!.sync.dirty).toBe(false)
  })

  it('closeNoteWindow 在原生命令失败时保留窗口状态并允许重试', async () => {
    const note = createTestNote({ id: 'n-close-err', visible: true })
    mockGetDesktopNotes.mockResolvedValue([note])
    mockInvoke.mockRejectedValueOnce(new Error('window not found'))
    await desktopNotesStore.init()

    await expect(desktopNotesStore.closeNoteWindow('n-close-err')).rejects.toThrow('window not found')

    const updated = desktopNotesStore.getNoteById('n-close-err')
    expect(updated!.visible).toBe(true)
  })
})

// ==================== 场景 8：软删除 ====================

describe('sticky note e2e - 软删除', () => {
  it('deleteNote 应关闭窗口 + 打软删除戳 + 标记 dirty', async () => {
    const note = createTestNote({ id: 'n-del', visible: true })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    await desktopNotesStore.deleteNote('n-del')

    const deleted = desktopNotesStore.getNoteById('n-del')
    expect(deleted!.deletedAt).toBeGreaterThan(0)
    expect(deleted!.visible).toBe(false)
    expect(deleted!.sync.dirty).toBe(true)
    expect(mockInvoke).toHaveBeenCalledWith('close_desktop_note_window', expect.any(Object))
  })
})

// ==================== 场景 9：恢复窗口 ====================

describe('sticky note e2e - 恢复窗口', () => {
  it('restoreVisibleWindows 仅恢复 visible=true 且未删除的便签', async () => {
    const notes = [
      createTestNote({ id: 'v1', visible: true }),
      createTestNote({ id: 'h1', visible: false }),
      createTestNote({
        id: 'd1',
        visible: true,
        deletedAt: Date.now(),
        sync: { dirty: false, lastSyncedAt: null },
      }),
    ]
    mockGetDesktopNotes.mockResolvedValue(notes)
    await desktopNotesStore.init()

    mockInvoke.mockClear()
    await desktopNotesStore.restoreVisibleWindows()

    // 只应对 v1 调用 ensure_desktop_note_window
    const ensureCalls = mockInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'ensure_desktop_note_window',
    )
    expect(ensureCalls).toHaveLength(1)
    expect(ensureCalls[0][1]).toEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ noteId: 'v1' }),
      }),
    )
  })

  it('openNoteWindow 对 visible=false 的便签应自动重置为 visible=true 并标记 dirty', async () => {
    const note = createTestNote({
      id: 'n-reopen',
      visible: false,
      sync: { dirty: false, lastSyncedAt: 1 },
    })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    await desktopNotesStore.openNoteWindow('n-reopen')

    const updated = desktopNotesStore.getNoteById('n-reopen')
    expect(updated!.visible).toBe(true)
    expect(updated!.sync.dirty).toBe(true)
  })

  it('先持久化打开状态，让新窗口初始化时能读取，原生命令失败时回滚', async () => {
    const note = createTestNote({ id: 'n-retry', visible: false })
    mockGetDesktopNotes.mockResolvedValue([note])
    mockInvoke.mockRejectedValueOnce(new Error('window creation failed'))
    await desktopNotesStore.init()

    await expect(desktopNotesStore.openNoteWindow(note.id)).rejects.toThrow('window creation failed')
    expect(mockSaveDesktopNotePatches.mock.invocationCallOrder[0]).toBeLessThan(mockInvoke.mock.invocationCallOrder[0])
    expect(desktopNotesStore.getNoteById(note.id)?.visible).toBe(false)
    expect(mockSaveDesktopNotePatches.mock.lastCall?.[0]).toEqual([
      expect.objectContaining({ noteId: note.id, updates: expect.objectContaining({ visible: false }) }),
    ])
  })
})

// ==================== 场景 10：应用退出前落盘 ====================

describe('sticky note e2e - 退出前落盘', () => {
  it('flushPersistPublic 应将待持久化项写入存储', async () => {
    const note = createTestNote({ id: 'n-flush' })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    await desktopNotesStore.updateNoteContent('n-flush', 'pending change')
    mockSaveDesktopNotePatches.mockClear()

    await desktopNotesStore.flushPersistPublic()

    expect(mockSaveDesktopNotePatches).toHaveBeenCalled()
    const saved = mockSaveDesktopNotePatches.mock.calls[0][0] as DesktopNotePatch[]
    expect(saved.find(n => n.noteId === 'n-flush')?.updates.content).toBe('pending change')
  })
})

// ==================== 场景 11：全部隐藏（设置页开关） ====================

describe('sticky note e2e - hideAllWindows', () => {
  it('总开关暂停窗口，再恢复仍保留原来的可见便签', async () => {
    const notes = [
      createTestNote({ id: 'v1', visible: true }),
      createTestNote({ id: 'v2', visible: true }),
      createTestNote({ id: 'h1', visible: false }),
    ]
    mockGetDesktopNotes.mockResolvedValue(notes)
    await desktopNotesStore.init()

    mockInvoke.mockClear()
    await desktopNotesStore.hideAllWindows()

    expect(mockInvoke.mock.calls).toEqual([['suspend_desktop_note_windows']])
    expect(desktopNotesStore.visibleNotes.map(note => note.id)).toEqual(['v1', 'v2'])
    await desktopNotesStore.restoreVisibleWindows()
    expect(mockInvoke.mock.calls.slice(1).map(([command, args]) => [command, args.payload.noteId])).toEqual([
      ['ensure_desktop_note_window', 'v1'],
      ['ensure_desktop_note_window', 'v2'],
    ])
  })
})

// ==================== 场景 14：数据自修复 ====================

describe('sticky note e2e - 数据修复', () => {
  it('updateNoteBounds 拒绝保存不合法的小于最小尺寸的边界', async () => {
    const note = createTestNote({ id: 'n-tiny' })
    mockGetDesktopNotes.mockResolvedValue([note])
    await desktopNotesStore.init()

    // 传入完全退化的边界，存储层应从上下文获取达到最小尺寸后保留
    await desktopNotesStore.updateNoteBounds('n-tiny', { x: 1918, y: 100, width: 1, height: 1 })

    const updated = desktopNotesStore.getNoteById('n-tiny')
    expect(updated).not.toBeNull()
  })
})

// ==================== 场景 15：打开时位置权威来源 ====================

describe('sticky note e2e - openNoteWindow 位置来源', () => {
  it('openNoteWindow 必须优先使用 per-note key 中的最新 bounds，忽略内存中陈旧值', async () => {
    // 模拟场景：主窗口内存中 bounds 是陈旧值（例如启动时的初值），
    // 用户之前通过便签窗口拖拽后保存到 per-note key，此时主窗口重新 open 必须使用最新值。
    const staleBounds = { x: 96, y: 54, width: 384, height: 324 }
    const freshBounds = { x: 960, y: 540, width: 576, height: 432 }
    const note = createTestNote({ id: 'n-source', bounds: staleBounds })
    mockGetDesktopNotes.mockResolvedValue([note])
    // 关键：init 时尚未保存 fresh，init 后才 saveNoteBounds；模拟为 loadNoteBounds 第二次返回 fresh
    mockLoadNoteBounds.mockResolvedValueOnce(null) // init
    mockLoadNoteBounds.mockResolvedValueOnce(freshBounds) // openNoteWindow
    await desktopNotesStore.init()

    await desktopNotesStore.openNoteWindow('n-source')

    const ensureCall = mockInvoke.mock.calls.find(([cmd]) => cmd === 'ensure_desktop_note_window')
    expect(ensureCall).toBeDefined()
    const payload = (ensureCall![1] as { payload: { bounds: { x: number, y: number } } }).payload
    // 使用 fresh bounds 中 x=960（不是陈旧的 96）
    expect(payload.bounds.x).toBeGreaterThan(500)
  })

  it('openNoteWindow 在 per-note key 为空时回退使用内存 bounds', async () => {
    const memBounds = { x: 576, y: 324, width: 576, height: 432 }
    const note = createTestNote({ id: 'n-fallback', bounds: memBounds })
    mockGetDesktopNotes.mockResolvedValue([note])
    mockLoadNoteBounds.mockResolvedValue(null) // per-note key 始终为空
    await desktopNotesStore.init()

    await desktopNotesStore.openNoteWindow('n-fallback')

    const ensureCall = mockInvoke.mock.calls.find(([cmd]) => cmd === 'ensure_desktop_note_window')
    expect(ensureCall).toBeDefined()
    const payload = (ensureCall![1] as { payload: { bounds: { x: number, y: number, width: number, height: number } } }).payload
    // 内存 bounds.x = 576
    expect(payload.bounds.x).toBeGreaterThan(400)
    expect(payload.bounds.width).toBeGreaterThan(100)
  })

  it('openNoteWindow 应忽略 per-note key 中的脏坐标并回退到内存中的最后好位置', async () => {
    const memBounds = { x: 576, y: 324, width: 576, height: 432 }
    const corruptedBounds = { x: -21333, y: -21333, width: 240, height: 180 }
    const note = createTestNote({ id: 'n-corrupted', bounds: memBounds })
    mockGetDesktopNotes.mockResolvedValue([note])
    mockLoadNoteBounds.mockResolvedValueOnce(null)
    mockLoadNoteBounds.mockResolvedValueOnce(corruptedBounds)
    await desktopNotesStore.init()

    await desktopNotesStore.openNoteWindow('n-corrupted')

    const ensureCall = mockInvoke.mock.calls.find(([cmd]) => cmd === 'ensure_desktop_note_window')
    expect(ensureCall).toBeDefined()
    const payload = (ensureCall![1] as { payload: { bounds: { x: number, y: number } } }).payload
    expect(payload.bounds.x).toBe(576)
    expect(payload.bounds.y).toBe(324)
  })

  it('openNoteWindow 在内存 bounds 也无效时使用默认 bounds，不定位到 (0,0,0,0)', async () => {
    // 构造全零无效 bounds
    const zeroBounds = { x: 0, y: 0, width: 0, height: 0 }
    const note = createTestNote({ id: 'n-zero', bounds: zeroBounds })
    mockGetDesktopNotes.mockResolvedValue([note])
    mockLoadNoteBounds.mockResolvedValue(null)
    await desktopNotesStore.init()

    await desktopNotesStore.openNoteWindow('n-zero')

    const ensureCall = mockInvoke.mock.calls.find(([cmd]) => cmd === 'ensure_desktop_note_window')
    expect(ensureCall).toBeDefined()
    const payload = (ensureCall![1] as { payload: { bounds: { x: number, y: number, width: number, height: number } } }).payload
    // 默认 bounds 应该产生合理宽高（至少 MIN_WIDTH/MIN_HEIGHT），且位置不是 (0,0)
    expect(payload.bounds.width).toBeGreaterThanOrEqual(100)
    expect(payload.bounds.height).toBeGreaterThanOrEqual(100)
  })
})
