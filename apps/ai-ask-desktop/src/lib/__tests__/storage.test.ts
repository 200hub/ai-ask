import type { AIPlatform, TranslationPlatform } from '$lib/types/platform'
import { DEFAULT_CONFIG } from '$lib/types/config'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type StoreData = Record<string, unknown>

const STORAGE_KEYS = {
  CONFIG: 'app_config',
  AI_PLATFORMS: 'ai_platforms',
  TRANSLATION_PLATFORMS: 'translation_platforms',
}

const builtInAI: AIPlatform[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    icon: 'chatgpt.svg',
    url: 'https://chat.openai.com',
    enabled: true,
    isCustom: false,
    sortOrder: 1,
    selectionToolbarAvailable: true,
  },
  {
    id: 'claude',
    name: 'Claude',
    icon: 'claude.svg',
    url: 'https://claude.ai',
    enabled: true,
    isCustom: false,
    sortOrder: 2,
    selectionToolbarAvailable: false,
  },
]

const builtInTranslation: TranslationPlatform[] = [
  {
    id: 'google',
    name: 'Google',
    icon: 'google.svg',
    url: 'https://translate.google.com',
    enabled: true,
    supportLanguages: ['en', 'zh'],
  },
]

let storeData: StoreData = {}
const saveSpy = vi.fn()
const invokeSpy = vi.fn()
let onStoreChange: ((key: string, resourceId?: number) => void) | undefined

vi.doMock('@tauri-apps/api/event', () => ({
  listen: async (name: string, callback: (event: { payload: { resourceId: number, key: string } }) => void) => {
    expect(name).toBe('app-store-changed')
    onStoreChange = (key, resourceId = 7) => callback({ payload: { key, resourceId } })
    return () => {
      onStoreChange = undefined
    }
  },
}))

vi.doMock('@tauri-apps/api/core', () => ({ invoke: invokeSpy }))

class MockStore {
  static async load() {
    return new MockStore()
  }

  async get<T>(key: string): Promise<T | undefined> {
    return storeData[key] as T | undefined
  }

  async set<T>(key: string, value: T): Promise<void> {
    storeData[key] = value
  }

  async delete(key: string): Promise<void> {
    delete storeData[key]
  }

  async save(): Promise<void> {
    await saveSpy()
  }

  readonly rid = 7
}

vi.doMock('@tauri-apps/plugin-store', () => ({
  Store: MockStore,
}))

vi.doMock('$lib/utils/constants', async importOriginal => ({
  ...await importOriginal<typeof import('$lib/utils/constants')>(),
  BUILT_IN_AI_PLATFORMS: builtInAI,
  BUILT_IN_TRANSLATION_PLATFORMS: builtInTranslation,
  DESKTOP_NOTES: {
    DEFAULT_WIDTH: 320,
    DEFAULT_HEIGHT: 280,
    MIN_WIDTH: 240,
    MIN_HEIGHT: 180,
    DEFAULT_OFFSET_X: 120,
    DEFAULT_OFFSET_Y: 120,
    DEFAULT_OFFSET_STEP: 24,
    POSITION_SANITY_LIMIT_X: 7680,
    POSITION_SANITY_LIMIT_Y: 4320,
    DEFAULT_COLOR: 'sunny',
  },
  DESKTOP_NOTE_COLOR_PRESETS: [
    { id: 'sunny' },
    { id: 'mint' },
    { id: 'sky' },
    { id: 'lavender' },
    { id: 'rose' },
    { id: 'slate' },
  ],
}))

let getConfig: (typeof import('$lib/utils/storage'))['getConfig']
let saveConfig: (typeof import('$lib/utils/storage'))['saveConfig']
let updateConfig: (typeof import('$lib/utils/storage'))['updateConfig']
let getAIPlatforms: (typeof import('$lib/utils/storage'))['getAIPlatforms']
let addCustomPlatform: (typeof import('$lib/utils/storage'))['addCustomPlatform']
let deleteAIPlatform: (typeof import('$lib/utils/storage'))['deleteAIPlatform']
let getTranslationPlatforms: (typeof import('$lib/utils/storage'))['getTranslationPlatforms']
let resetToDefaults: (typeof import('$lib/utils/storage'))['resetToDefaults']
let getDesktopNotes: (typeof import('$lib/utils/storage'))['getDesktopNotes']
let saveDesktopNotePatches: (typeof import('$lib/utils/storage'))['saveDesktopNotePatches']
let loadNoteBounds: (typeof import('$lib/utils/storage'))['loadNoteBounds']

beforeEach(async () => {
  storeData = {}
  saveSpy.mockClear()
  onStoreChange = undefined
  invokeSpy.mockClear()
  vi.resetModules()

  const storageModule = await import('$lib/utils/storage')
  getConfig = storageModule.getConfig
  saveConfig = storageModule.saveConfig
  updateConfig = storageModule.updateConfig
  getAIPlatforms = storageModule.getAIPlatforms
  addCustomPlatform = storageModule.addCustomPlatform
  deleteAIPlatform = storageModule.deleteAIPlatform
  getTranslationPlatforms = storageModule.getTranslationPlatforms
  resetToDefaults = storageModule.resetToDefaults
  getDesktopNotes = storageModule.getDesktopNotes
  saveDesktopNotePatches = storageModule.saveDesktopNotePatches
  loadNoteBounds = storageModule.loadNoteBounds
})

afterEach(() => vi.restoreAllMocks())

describe('storage utilities', () => {
  it('shares one pending store load between concurrent callers', async () => {
    const storage = await import('$lib/utils/storage')
    let finishLoad!: (store: MockStore) => void
    const loaded = vi.spyOn(MockStore, 'load').mockReturnValueOnce(new Promise((resolve) => {
      finishLoad = resolve
    }))
    const first = storage.initStore()
    const second = storage.initStore()
    expect(loaded).toHaveBeenCalledOnce()
    const store = new MockStore()
    finishLoad(store)

    expect(await first).toBe(store)
    expect(await second).toBe(store)
  })

  it('allows retrying a failed native store initialization', async () => {
    const storage = await import('$lib/utils/storage')
    vi.spyOn(MockStore, 'load').mockRejectedValueOnce(new Error('Native store unavailable'))

    await expect(storage.initStore()).rejects.toThrow('Native store unavailable')
    await expect(storage.initStore()).resolves.toBeInstanceOf(MockStore)
  })

  it('does not replace existing configuration with defaults after a transient read failure', async () => {
    storeData.app_config = { ...DEFAULT_CONFIG, theme: 'dark' }
    vi.spyOn(MockStore.prototype, 'get').mockRejectedValueOnce(new Error('Read unavailable'))

    await expect(updateConfig({ locale: 'en-US' })).rejects.toThrow('Read unavailable')

    expect(storeData.app_config).toEqual({ ...DEFAULT_CONFIG, theme: 'dark' })
    expect(saveSpy).not.toHaveBeenCalled()
    expect(await updateConfig({ locale: 'en-US' })).toMatchObject({ theme: 'dark', locale: 'en-US' })
  })

  it('reports failed notebook and geometry reads instead of returning an empty notebook or fallback placement', async () => {
    const read = vi.spyOn(MockStore.prototype, 'get').mockRejectedValueOnce(new Error('Read unavailable'))
    await expect(getDesktopNotes()).rejects.toThrow('Read unavailable')
    read.mockRejectedValueOnce(new Error('Geometry unavailable'))
    await expect(loadNoteBounds('existing-note')).rejects.toThrow('Geometry unavailable')
  })

  it('reports invalid notebook storage instead of treating it as a new notebook', async () => {
    storeData.desktop_notes = { invalid: 'not an array' }

    await expect(getDesktopNotes()).rejects.toThrow('Desktop notes storage is invalid')
  })

  it('preserves cloud account ownership while normalizing notes', async () => {
    storeData.desktop_notes = [{ id: 'owned-note', updatedAt: 42, deletedAt: null, sync: { ownerId: 'https://sync.test#account-a', dirty: true } }]

    expect((await getDesktopNotes())[0].sync.ownerId).toBe('https://sync.test#account-a')
  })

  it('can observe note content without treating window placement changes as cloud edits', async () => {
    const { watchDesktopNotes } = await import('$lib/utils/storage')
    const changed = vi.fn()
    const stop = await watchDesktopNotes(changed, { includeBounds: false })

    onStoreChange?.('note_bounds_owned-note')
    onStoreChange?.('desktop_notes', 42)
    onStoreChange?.('desktop_notes')

    expect(changed).toHaveBeenCalledTimes(1)
    stop()
    expect(onStoreChange).toBeUndefined()
  })

  it('reads current platform changes only for a matching store and key', async () => {
    const { watchPendingPlatformConfigs } = await import('$lib/utils/storage')
    const changed = vi.fn()
    const stop = await watchPendingPlatformConfigs(changed)
    storeData.ai_platform_sync = { ownerId: 'a', profiles: { a: { rows: [{ dirty: true }] } } }
    onStoreChange?.('desktop_notes')
    onStoreChange?.('ai_platform_sync', 42)
    onStoreChange?.('ai_platform_sync')
    await Promise.resolve()
    expect(changed).toHaveBeenCalledTimes(1)
    delete storeData.ai_platform_sync
    onStoreChange?.('ai_platform_sync')
    await Promise.resolve()
    expect(changed).toHaveBeenCalledTimes(1)
    storeData.ai_platform_sync = { ownerId: 'b', profiles: { b: { rows: [{ dirty: true }] } } }
    onStoreChange?.('ai_platform_sync')
    stop()
    await Promise.resolve()
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('propagates placement write failures so exit can be cancelled and retried', async () => {
    const { saveNoteBounds } = await import('$lib/utils/storage')
    saveSpy.mockRejectedValueOnce(new Error('Disk unavailable'))

    await expect(saveNoteBounds('owned-note', { x: 100, y: 100, width: 320, height: 280 })).rejects.toThrow('Disk unavailable')
  })

  it('keeps Todo view preferences independent per note and clears them on removal', async () => {
    const { deleteNoteTodoPreferences, loadNoteTodoPreferences, saveNoteTodoPreferences } = await import('$lib/utils/storage')
    await Promise.all([
      saveNoteTodoPreferences('first', { hideCompleted: true, sort: 'deadline' }),
      saveNoteTodoPreferences('second', { hideCompleted: false, sort: 'priority' }),
    ])
    expect(await loadNoteTodoPreferences('first')).toEqual({ hideCompleted: true, sort: 'deadline' })
    expect(await loadNoteTodoPreferences('second')).toEqual({ hideCompleted: false, sort: 'priority' })

    await deleteNoteTodoPreferences('first')
    expect(await loadNoteTodoPreferences('first')).toEqual({ hideCompleted: false, sort: 'manual' })
    expect(await loadNoteTodoPreferences('second')).toEqual({ hideCompleted: false, sort: 'priority' })
  })

  it('returns default config on first load and persists it', async () => {
    const config = await getConfig()

    expect(config).toEqual(DEFAULT_CONFIG)
    expect(config.gatewayEnabled).toBe(false)
    expect(storeData[STORAGE_KEYS.CONFIG]).toEqual(DEFAULT_CONFIG)
    expect(saveSpy).toHaveBeenCalled()
  })

  it('keeps unified chat off for legacy and malformed preferences until explicitly enabled', async () => {
    for (const value of [undefined, null, 'true', 'false', 1, {}, false]) {
      storeData.app_config = value === undefined ? {} : { gatewayEnabled: value }
      expect((await getConfig()).gatewayEnabled).toBe(false)
    }
    expect(saveSpy).not.toHaveBeenCalled()
    await updateConfig({ gatewayEnabled: true })
    await updateConfig({ theme: 'dark' })
    expect((await getConfig()).gatewayEnabled).toBe(true)
    await updateConfig({ gatewayEnabled: false })
    expect(await getConfig()).toMatchObject({ gatewayEnabled: false, theme: 'dark' })
  })

  it('does not accidentally persist a failed opt-in on the next settings change', async () => {
    await saveConfig(DEFAULT_CONFIG)
    saveSpy.mockRejectedValueOnce(new Error('Disk full'))
    await expect(updateConfig({ gatewayEnabled: true })).rejects.toThrow('Disk full')
    expect(await updateConfig({ theme: 'dark' })).toMatchObject({ gatewayEnabled: false, theme: 'dark' })
  })

  it('uses typed toolbar preferences without rewriting the configuration on read', async () => {
    const stored = {
      ...DEFAULT_CONFIG,
      selectionToolbarIgnoredApps: 'notepad.exe, chrome.exe',
      selectionToolbarTemporaryDisableDurationMs: '300000',
      selectionToolbarTemporaryDisabledUntil: '1700000000000',
    }
    storeData.app_config = stored
    expect(await getConfig()).toMatchObject({
      selectionToolbarIgnoredApps: [],
      selectionToolbarEnabled: false,
      selectionToolbarTemporaryDisableDurationMs: DEFAULT_CONFIG.selectionToolbarTemporaryDisableDurationMs,
      selectionToolbarTemporaryDisabledUntil: null,
    })
    expect(storeData.app_config).toBe(stored)
    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('keeps only valid app names and positive integer milliseconds', async () => {
    storeData.app_config = {
      selectionToolbarIgnoredApps: [' Editor.exe ', 'editor.exe', {}, 5, ' ', 'browser.exe'],
      selectionToolbarTemporaryDisableDurationMs: 300_000,
      selectionToolbarTemporaryDisabledUntil: 1_700_000_000_000,
    }
    expect(await getConfig()).toMatchObject({
      selectionToolbarIgnoredApps: ['Editor.exe', 'browser.exe'],
      selectionToolbarTemporaryDisableDurationMs: 300_000,
      selectionToolbarTemporaryDisabledUntil: 1_700_000_000_000,
    })
    storeData.app_config = { selectionToolbarIgnoredApps: null, selectionToolbarTemporaryDisabledUntil: 0.5 }
    expect(await getConfig()).toMatchObject({ selectionToolbarIgnoredApps: [], selectionToolbarTemporaryDisabledUntil: null })
  })

  it('never overwrites malformed settings with first-run defaults', async () => {
    storeData.app_config = false
    await expect(updateConfig({ theme: 'dark' })).rejects.toThrow('Application configuration storage is invalid')
    expect(storeData.app_config).toBe(false)
    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('keeps synchronization off when a different service was configured', async () => {
    storeData.app_config = {
      desktopNotesServerUrl: 'https://other.example.test',
      desktopNotesSyncEnabled: true,
      desktopNotesLastSyncedAt: 100,
    }
    const config = await getConfig()
    expect(config).not.toHaveProperty('desktopNotesServerUrl')
    expect(config).toMatchObject({ desktopNotesSyncEnabled: false, desktopNotesLastSyncedAt: null })
    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('updates config while normalizing proxy settings', async () => {
    await saveConfig(DEFAULT_CONFIG)

    const updated = await updateConfig({
      proxy: { type: 'custom', host: 'proxy.local', port: '7000' },
      theme: 'dark',
    })

    expect(updated.proxy).toEqual({ type: 'custom', host: 'proxy.local', port: '7000' })
    expect(updated.theme).toBe('dark')
    expect(storeData[STORAGE_KEYS.CONFIG]).toMatchObject({ theme: 'dark' })
  })

  it('keeps changes from concurrent configuration updates', async () => {
    await saveConfig(DEFAULT_CONFIG)

    await Promise.all([
      updateConfig({ theme: 'dark' }),
      updateConfig({ desktopNotesEnabled: true }),
    ])

    expect(await getConfig()).toMatchObject({ theme: 'dark', desktopNotesEnabled: true })
  })

  it('initializes AI platforms from built-ins when empty', async () => {
    const platforms = await getAIPlatforms()

    expect(platforms).toEqual(builtInAI)
    expect(storeData[STORAGE_KEYS.AI_PLATFORMS]).toEqual(builtInAI)
  })

  it('forces built-in selection toolbar availability to defaults', async () => {
    storeData[STORAGE_KEYS.AI_PLATFORMS] = builtInAI.map(platform => ({
      ...platform,
      selectionToolbarAvailable: true,
    }))

    const platforms = await getAIPlatforms()
    const claude = platforms.find(platform => platform.id === 'claude')

    expect(claude?.selectionToolbarAvailable).toBe(false)
    expect(
      (storeData[STORAGE_KEYS.AI_PLATFORMS] as AIPlatform[])[1].selectionToolbarAvailable,
    ).toBe(false)
  })

  it('keeps equivalent platform settings without rewriting the store', async () => {
    storeData[STORAGE_KEYS.AI_PLATFORMS] = builtInAI.map(platform =>
      Object.fromEntries(Object.entries({ ...platform, preload: false }).reverse()),
    )
    expect(await getAIPlatforms()).toMatchObject(builtInAI)
    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('adds and deletes custom AI platforms', async () => {
    const base = await getAIPlatforms()
    expect(base).toHaveLength(2)

    const custom = await addCustomPlatform({
      name: 'Custom',
      icon: 'custom.svg',
      url: 'https://custom.ai',
      enabled: true,
      userAgent: '',
    })

    expect(custom.isCustom).toBe(true)
    expect(custom.sortOrder).toBe(3)

    await deleteAIPlatform(custom.id)
    const platforms = storeData[STORAGE_KEYS.AI_PLATFORMS] as AIPlatform[]
    expect(platforms.find(item => item.id === custom.id)).toBeUndefined()
  })

  it('keeps AI platform profiles separate by sync account and preserves local settings on sign-out', async () => {
    const { applyPlatformConfigs, getPendingPlatformConfigs, releasePlatformConfigProfile, selectPlatformConfigProfile } = await import('$lib/utils/storage')
    const local = await addCustomPlatform({ name: 'Local model', url: 'https://model.example.test', icon: 'device-model.svg', enabled: true })
    const privatePlatform = await addCustomPlatform({ name: 'Private model', url: 'https://user:secret@model.example.test', icon: '', enabled: true })
    const alice = 'https://sync.example.test/api/v1#alice'
    await selectPlatformConfigProfile(alice)
    expect((await getPendingPlatformConfigs(alice)).map(row => row.id)).toEqual([local.id])
    await applyPlatformConfigs(alice, [{
      id: local.id,
      updatedAt: 1,
      settings: {
        isCustom: true,
        name: 'Alice remote model',
        url: local.url,
        sortOrder: 3,
        enabled: false,
        preload: true,
      },
    }])
    expect(await getAIPlatforms()).toContainEqual(expect.objectContaining({ id: privatePlatform.id }))
    expect(await getAIPlatforms()).toContainEqual(expect.objectContaining({ id: local.id, name: 'Alice remote model', enabled: false, preload: true, icon: 'device-model.svg' }))

    const bob = 'https://sync.example.test/api/v1#bob'
    await selectPlatformConfigProfile(bob)
    expect(await getAIPlatforms()).toHaveLength(builtInAI.length)
    expect(await getPendingPlatformConfigs(bob)).toEqual([])
    await expect(applyPlatformConfigs(alice, [])).rejects.toThrow('Platform configuration account changed')
    await releasePlatformConfigProfile()
    expect(await getAIPlatforms()).toContainEqual(expect.objectContaining({ id: local.id, name: 'Local model' }))
    await selectPlatformConfigProfile(alice)
    expect(await getAIPlatforms()).toContainEqual(expect.objectContaining({ id: local.id, name: 'Alice remote model' }))
  })

  it('keeps an AI platform edit made after sending a sync request', async () => {
    const { applyPlatformConfigs, getPendingPlatformConfigs, selectPlatformConfigProfile, updateAIPlatform } = await import('$lib/utils/storage')
    const owner = 'https://sync.example.test/api/v1#alice'
    await selectPlatformConfigProfile(owner)
    const custom = await addCustomPlatform({ name: 'Pending model', url: 'https://model.example.test', icon: '', enabled: true })
    const submitted = await getPendingPlatformConfigs(owner)
    await updateAIPlatform(custom.id, { preload: true })
    await applyPlatformConfigs(owner, submitted)
    expect(await getPendingPlatformConfigs(owner)).toEqual([
      expect.objectContaining({ id: custom.id, settings: expect.objectContaining({ preload: true }) }),
    ])
    expect(await getAIPlatforms()).toContainEqual(expect.objectContaining({ id: custom.id, preload: true }))
  })

  it('resets persisted data to defaults', async () => {
    storeData[STORAGE_KEYS.CONFIG] = { theme: 'dark' }
    storeData[STORAGE_KEYS.AI_PLATFORMS] = []
    storeData[STORAGE_KEYS.TRANSLATION_PLATFORMS] = []

    await resetToDefaults()

    expect(storeData[STORAGE_KEYS.CONFIG]).toEqual(DEFAULT_CONFIG)
    expect(storeData[STORAGE_KEYS.AI_PLATFORMS]).toEqual(builtInAI)
    expect(storeData[STORAGE_KEYS.TRANSLATION_PLATFORMS]).toEqual(builtInTranslation)
  })

  it('returns translation platforms from built-ins when missing', async () => {
    const translations = await getTranslationPlatforms()

    expect(translations).toEqual(builtInTranslation)
    expect(storeData[STORAGE_KEYS.TRANSLATION_PLATFORMS]).toEqual(builtInTranslation)
  })

  it('selects the newest copy of a repeated ID and the last copy on ties', async () => {
    storeData.desktop_notes = [
      { id: 'same', updatedAt: 2, deletedAt: null, content: 'first' },
      { id: 'same', updatedAt: 2, deletedAt: null, content: 'second' },
      { id: 'same', updatedAt: 1, deletedAt: null, content: 'old' },
    ]
    expect(await getDesktopNotes()).toMatchObject([{ id: 'same', content: 'second' }])
  })

  it('uses only the current deletion field without inventing a fresh timestamp', async () => {
    storeData.desktop_notes = [
      { id: 'active', updatedAt: 550, deletedAt: null, sync: { deleted: true, dirty: false } },
      { id: 'removed', updatedAt: 550, deletedAt: 500, sync: { deleted: false } },
      { id: 'unsupported', updatedAt: 550, sync: { deleted: true } },
      { id: 'broken', updatedAt: 550, deletedAt: '500' },
      { id: 'no-revision', deletedAt: null },
      { id: '', deletedAt: null },
    ]
    const notes = await getDesktopNotes()
    expect(notes.map(note => [note.id, note.deletedAt])).toEqual([['active', null], ['removed', 500]])
    expect(storeData.desktop_notes).toHaveLength(6)
    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('prefers logical pixels and ignores percent-only cached placements', async () => {
    const percent = { leftPercent: 0.01, topPercent: 0.02, rightPercent: 0.11, bottomPercent: 0.13 }
    const pixels = { x: 410.5, y: 60, width: 390, height: 240, monitor: 'windows:panel' }
    storeData.desktop_notes = [
      { id: 'note-1', updatedAt: 550, color: 'sky', deletedAt: null, bounds: { ...percent, ...pixels } },
      { id: 'note-2', updatedAt: 550, deletedAt: null, bounds: percent },
    ]
    const notes = await getDesktopNotes()
    expect(notes[0].bounds).toEqual(pixels)
    expect(notes[0].color).toBe('sky')
    expect(notes[1].bounds).toEqual({ x: 120, y: 120, width: 320, height: 280 })
    storeData.note_bounds_cache = percent
    expect(await loadNoteBounds('cache')).toBeNull()
    storeData.note_bounds_cache = { ...percent, ...pixels }
    expect(await loadNoteBounds('cache')).toEqual(pixels)
  })

  it('rejects invalid cached geometry instead of coercing it into a new position', async () => {
    for (const invalid of [{ x: null }, { x: '20' }, { width: false }, { height: -1 }, { monitor: {}, x: -21333 }]) {
      storeData.note_bounds_bad = { x: 120, y: 120, width: 320, height: 280, ...invalid }
      expect(await loadNoteBounds('bad')).toBeNull()
    }
  })

  it('normalizes invalid desktop note bounds into a valid rectangle', async () => {
    storeData.desktop_notes = [
      {
        id: 'note-invalid-bounds',
        title: 'Bad bounds',
        content: 'Test',
        color: 'sky',
        visible: true,
        bounds: {
          x: Number.NaN,
          y: Number.NaN,
          width: -10,
          height: 0,
        },
        createdAt: 1,
        updatedAt: 2,
        deletedAt: null,
        sync: { dirty: false, lastSyncedAt: null },
      },
    ]

    const notes = await getDesktopNotes()
    expect(notes).toHaveLength(1)
    // 非法字段降级为默认值，width/height 至少满足最小尺寸
    expect(Number.isFinite(notes[0].bounds.x)).toBe(true)
    expect(Number.isFinite(notes[0].bounds.y)).toBe(true)
    expect(notes[0].bounds.width).toBeGreaterThanOrEqual(240)
    expect(notes[0].bounds.height).toBeGreaterThanOrEqual(180)
  })

  it('delegates note patches to the native transaction', async () => {
    const patches = [{ noteId: 'note-2', updates: { content: '- item' } }]
    await saveDesktopNotePatches(patches)
    expect(invokeSpy).toHaveBeenCalledWith('persist_desktop_note_patches', { patches })
  })

  it('ignores corrupted per-note bounds instead of returning poisoned coordinates', async () => {
    storeData.note_bounds_bad = { x: -21333, y: -21333, width: 240, height: 180 }

    const bounds = await loadNoteBounds('bad')

    expect(bounds).toBeNull()
  })

  it('round-trips independent physical displays and precise logical offsets', async () => {
    const { saveNoteBounds } = await import('$lib/utils/storage')
    const inner = { x: 73.5, y: 96.5, width: 320, height: 280 }
    const external = { x: 150 + 1 / 3, y: 112 + 2 / 3, width: 320 + 2 / 3, height: 280 }
    const placement = {
      ...inner,
      monitor: 'windows:inner',
      preferredMonitor: 'windows:aoc',
      monitorBounds: { 'windows:inner': inner, 'windows:aoc': external },
    }
    await saveNoteBounds('multi', placement)
    expect(await loadNoteBounds('multi')).toEqual(placement)
  })

  it('discards a malformed display entry without discarding the other saved display', async () => {
    const bounds = { x: 170.5, y: 96, width: 320, height: 280 }
    storeData.note_bounds_multi = {
      ...bounds,
      monitor: 'windows:aoc',
      monitorBounds: { 'windows:aoc': bounds, 'windows:projector': { ...bounds, x: 'no' } },
    }
    expect(await loadNoteBounds('multi')).toEqual({ ...bounds, monitor: 'windows:aoc', monitorBounds: { 'windows:aoc': bounds } })
  })
})
