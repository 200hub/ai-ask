import type { PlatformConfigRow } from 'ai-ask-contract'
import type { PendingPlatform, PlatformConfigProfile } from 'ai-ask-shared/platform-config-sync'

import type { DesktopNoteTodoPreferences } from 'ai-ask-shared/todo'
import type { AppConfig, ProxyConfig } from '../types/config'
import type { DesktopNote, DesktopNoteBounds, DesktopNoteColor, DesktopNotePatch, DesktopNoteSyncState } from '../types/desktop-note'
import type { AIPlatform, TranslationPlatform } from '../types/platform'
/**
 * 存储工具类 - 用于配置的持久化
 */
import { core } from '@h-ai/core'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Store } from '@tauri-apps/plugin-store'
import { noteRowSchema } from 'ai-ask-contract'
import { mergePlatformConfigRows, recordPlatformConfigChanges, samePlatformFields, seedPlatformConfigProfile } from 'ai-ask-shared/platform-config-sync'
import { normalizeDesktopNoteTodoPreferences } from 'ai-ask-shared/todo'
import { DEFAULT_CONFIG } from '../types/config'
import {
  BUILT_IN_AI_PLATFORMS,
  BUILT_IN_TRANSLATION_PLATFORMS,
  DESKTOP_NOTE_COLOR_PRESETS,
  DESKTOP_NOTE_TODO_PREFERENCES_KEY_PREFIX,
  DESKTOP_NOTES,
  GLOBAL_SHORTCUT_SETTINGS,
  HAI_SYNC,
  STORE_CHANGE_EVENT,
} from './constants'
import { normalizeDesktopNoteBounds, normalizeStoredDesktopNoteBounds } from './desktop-note-bounds'
import { logger } from './logger'

/**
 * 配置存储键
 */
const STORAGE_KEYS = {
  CONFIG: 'app_config',
  AI_PLATFORMS: 'ai_platforms',
  PLATFORM_CONFIG_SYNC: 'ai_platform_sync',
  TRANSLATION_PLATFORMS: 'translation_platforms',
  DESKTOP_NOTES: 'desktop_notes',
}
const NOTE_BOUNDS_PREFIX = 'note_bounds_'

const DESKTOP_NOTE_COLOR_IDS = new Set<DesktopNoteColor>(
  DESKTOP_NOTE_COLOR_PRESETS.map(item => item.id),
)

function normalizeDesktopNoteColor(value: unknown): DesktopNoteColor {
  if (typeof value === 'string' && DESKTOP_NOTE_COLOR_IDS.has(value as DesktopNoteColor)) {
    return value as DesktopNoteColor
  }

  return DESKTOP_NOTES.DEFAULT_COLOR as DesktopNoteColor
}

function normalizeDesktopNoteSync(value: unknown): DesktopNoteSyncState {
  const candidate = value as Partial<DesktopNoteSyncState> | null | undefined
  const lastSyncedAt = typeof candidate?.lastSyncedAt === 'number' && Number.isFinite(candidate.lastSyncedAt)
    ? candidate.lastSyncedAt
    : null

  return {
    ...(candidate?.base && candidate.dirty ? { base: noteRowSchema.safeParse(candidate.base).data } : {}),
    ...(typeof candidate?.ownerId === 'string' && candidate.ownerId ? { ownerId: candidate.ownerId } : {}),
    dirty: candidate?.dirty !== false,
    lastSyncedAt,
  }
}

function isNoteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function normalizeDesktopNote(partial: Partial<DesktopNote>): DesktopNote | null {
  const { id, deletedAt, updatedAt } = partial
  if (typeof id !== 'string' || !id.trim())
    return null
  // 原生补丁需要明确的版本和删除状态。无效记录保留在原处，不能临时编造时间再上传。
  if (!isNoteTimestamp(updatedAt) || (deletedAt !== null && !isNoteTimestamp(deletedAt))) {
    logger.warn('Skipping desktop note with invalid revision or deletion state')
    return null
  }
  return {
    id,
    title: partial.title ?? '',
    content: partial.content ?? '',
    ...(partial.kind === 'todo' ? { kind: 'todo' } : {}),
    color: normalizeDesktopNoteColor(partial.color),
    visible: partial.visible ?? true,
    bounds: normalizeDesktopNoteBounds(partial.bounds),
    createdAt: isNoteTimestamp(partial.createdAt) ? partial.createdAt : updatedAt,
    updatedAt,
    deletedAt,
    sync: normalizeDesktopNoteSync(partial.sync),
  }
}

function normalizeDesktopNotes(value: unknown): DesktopNote[] {
  if (!Array.isArray(value)) {
    if (value !== undefined)
      throw new Error('Desktop notes storage is invalid')
    return []
  }

  // 同一 ID 只显示最新版本，避免 Svelte 列表键重复。
  const deduped = new Map<string, DesktopNote>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object')
      continue
    const note = normalizeDesktopNote(entry)
    if (!note)
      continue
    const existing = deduped.get(note.id)
    if (!existing || note.updatedAt >= existing.updatedAt) {
      deduped.set(note.id, note)
    }
  }

  return Array.from(deduped.values())
}

function normalizeProxyConfig(proxy: ProxyConfig | undefined): ProxyConfig {
  if (proxy?.type !== 'custom')
    return { type: 'system' }
  return { type: 'custom', host: proxy.host, port: proxy.port }
}

function normalizeIgnoredAppsConfig(value: unknown): string[] {
  if (!Array.isArray(value))
    return []
  const apps = new Map<string, string>()
  for (const entry of value) {
    if (typeof entry !== 'string')
      continue
    const name = entry.trim()
    const key = name.toLowerCase()
    if (name && !apps.has(key))
      apps.set(key, name)
  }
  return Array.from(apps.values())
}

function positiveMilliseconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

/**
 * Store实例
 */
let storeLoading: Promise<Store> | null = null
let configWrites = Promise.resolve()

export function withConfigWrite<T>(write: () => Promise<T>): Promise<T> {
  const result = configWrites.then(write)
  configWrites = result.then(() => {}, () => {})
  return result
}

/**
 * 初始化Store
 */
export async function initStore(): Promise<Store> {
  if (!storeLoading) {
    const loading = Store.load('config.json')
    storeLoading = loading
    void loading.catch(() => {
      if (storeLoading === loading)
        storeLoading = null
    })
  }
  return storeLoading
}

/**
 * 获取应用配置
 */
export async function getConfig(): Promise<AppConfig> {
  try {
    const storeInstance = await initStore()
    const config = await storeInstance.get<AppConfig>(STORAGE_KEYS.CONFIG)

    if (config === undefined) {
      // 首次运行，返回默认配置
      await saveConfig(DEFAULT_CONFIG)
      return DEFAULT_CONFIG
    }
    if (!config || typeof config !== 'object' || Array.isArray(config))
      throw new TypeError('Application configuration storage is invalid')

    // 多个窗口会同时读配置。读取时只校验内存副本，避免将过时快照写回。
    const { desktopNotesServerUrl, ...settings } = config as AppConfig & { desktopNotesServerUrl?: unknown }
    const merged: AppConfig = { ...DEFAULT_CONFIG, ...settings }
    merged.gatewayEnabled = settings.gatewayEnabled === true
    merged.proxy = normalizeProxyConfig(merged.proxy)
    // 切换服务必须重新确认同步，不能把其他服务上的启用状态沿用到本服务。
    if (desktopNotesServerUrl && desktopNotesServerUrl !== HAI_SYNC.DEFAULT_SERVER_URL) {
      merged.desktopNotesSyncEnabled = false
      merged.desktopNotesLastSyncedAt = null
    }
    for (const { kind } of GLOBAL_SHORTCUT_SETTINGS) {
      if (typeof merged[kind] !== 'string')
        merged[kind] = DEFAULT_CONFIG[kind]
    }
    const disabledUntil = positiveMilliseconds(merged.selectionToolbarTemporaryDisabledUntil)
    // 无法确认划词排除范围时先停用，避免在用户曾排除的应用中继续取词。
    if (!Array.isArray(merged.selectionToolbarIgnoredApps)
      || (merged.selectionToolbarTemporaryDisabledUntil !== null && disabledUntil === null)) {
      merged.selectionToolbarEnabled = false
    }
    merged.selectionToolbarIgnoredApps = normalizeIgnoredAppsConfig(merged.selectionToolbarIgnoredApps)
    merged.selectionToolbarTemporaryDisableDurationMs = positiveMilliseconds(merged.selectionToolbarTemporaryDisableDurationMs)
      ?? DEFAULT_CONFIG.selectionToolbarTemporaryDisableDurationMs
    merged.selectionToolbarTemporaryDisabledUntil = disabledUntil
    return merged
  }
  catch (error) {
    logger.error('Failed to get config', error)
    throw error
  }
}

/**
 * 保存应用配置
 */
export async function saveConfig(config: AppConfig, previous?: AppConfig): Promise<void> {
  try {
    const storeInstance = await initStore()
    await storeInstance.set(STORAGE_KEYS.CONFIG, config)
    try {
      await storeInstance.save()
    }
    catch (error) {
      // Store.set 先更新进程内缓存。写盘失败时避免后续无关设置带上未生效的开关。
      if (previous)
        await storeInstance.set(STORAGE_KEYS.CONFIG, previous)
      throw error
    }
  }
  catch (error) {
    logger.error('Failed to save config', error)
    throw error
  }
}

/**
 * 更新配置的部分字段
 */
export function updateConfig(updates: Partial<AppConfig>): Promise<AppConfig> {
  return withConfigWrite(async () => {
    try {
      const currentConfig = await getConfig()
      const newConfig: AppConfig = { ...currentConfig, ...updates }
      newConfig.proxy = normalizeProxyConfig(newConfig.proxy)
      await saveConfig(newConfig, currentConfig)
      return newConfig
    }
    catch (error) {
      logger.error('Failed to update config', error)
      throw error
    }
  })
}

/**
 * 获取桌面便签列表
 */
export async function getDesktopNotes(): Promise<DesktopNote[]> {
  try {
    const storeInstance = await initStore()
    const raw = await storeInstance.get<DesktopNote[]>(STORAGE_KEYS.DESKTOP_NOTES)
    return normalizeDesktopNotes(raw)
  }
  catch (error) {
    logger.error('Failed to get desktop notes', error)
    throw error
  }
}

/** 原生层只通知键名。直接订阅 Store 的任意键都会向窗口传输整个便签数组。 */
export function watchStoreKey(store: Store, key: string | null, onChange: (changed: string) => void) {
  return listen<{ resourceId: number, key: string }>(STORE_CHANGE_EVENT, ({ payload }) => {
    if (payload.resourceId === store.rid && (key === null || key === payload.key))
      onChange(payload.key)
  })
}

export async function watchDesktopNotes(onChange: () => void, options?: { includeBounds?: boolean }): Promise<() => void> {
  const storeInstance = await initStore()
  return watchStoreKey(storeInstance, null, (key) => {
    if (key === STORAGE_KEYS.DESKTOP_NOTES || (options?.includeBounds !== false && key.startsWith(NOTE_BOUNDS_PREFIX))) {
      onChange()
    }
  })
}

/**
 * 在同一笔写入中保存字段补丁，返回发生编辑冲突的原便签 ID。
 */
export async function saveDesktopNotePatches(patches: DesktopNotePatch[]): Promise<string[]> {
  return invoke('persist_desktop_note_patches', { patches })
}

/**
 * 保存单个便签的位置（per-note key，避免多窗口并发 read-modify-write 竞态）
 *
 * 使用独立 key `note_bounds_<noteId>`，每个便签窗口只写自己的 key，
 * Tauri plugin-store 对同一 store 的写操作在 Rust 侧串行化，彻底消除竞态。
 */
export async function saveNoteBounds(noteId: string, bounds: DesktopNoteBounds): Promise<void> {
  try {
    await withConfigWrite(async () => {
      const storeInstance = await initStore()
      await storeInstance.set(`${NOTE_BOUNDS_PREFIX}${noteId}`, normalizeDesktopNoteBounds(bounds))
      await storeInstance.save()
    })
  }
  catch (error) {
    logger.error('Failed to save note bounds', { noteId, error })
    throw error
  }
}

/**
 * 读取单个便签的位置（per-note key）
 */
export async function loadNoteBounds(noteId: string): Promise<DesktopNoteBounds | null> {
  try {
    const storeInstance = await initStore()
    const raw = await storeInstance.get<unknown>(`${NOTE_BOUNDS_PREFIX}${noteId}`)
    if (!raw) {
      return null
    }
    const normalized = normalizeStoredDesktopNoteBounds(raw)
    if (!normalized) {
      logger.warn('Ignoring invalid note bounds from storage', { noteId })
      return null
    }
    return normalized
  }
  catch (error) {
    logger.error('Failed to load note bounds', { noteId, error })
    throw error
  }
}

/**
 * 删除单个便签的位置缓存（便签删除时调用，清理孤立 key）
 */
export async function deleteNoteBounds(noteId: string): Promise<void> {
  try {
    const storeInstance = await initStore()
    await storeInstance.delete(`${NOTE_BOUNDS_PREFIX}${noteId}`)
    await storeInstance.save()
  }
  catch (error) {
    logger.warn('Failed to delete note bounds', { noteId, error })
  }
}

export async function loadNoteTodoPreferences(noteId: string): Promise<DesktopNoteTodoPreferences> {
  const store = await initStore()
  const value = await store.get<unknown>(`${DESKTOP_NOTE_TODO_PREFERENCES_KEY_PREFIX}${noteId}`)
  return normalizeDesktopNoteTodoPreferences(value)
}

export function saveNoteTodoPreferences(noteId: string, preferences: DesktopNoteTodoPreferences): Promise<void> {
  return withConfigWrite(async () => {
    const store = await initStore()
    await store.set(`${DESKTOP_NOTE_TODO_PREFERENCES_KEY_PREFIX}${noteId}`, normalizeDesktopNoteTodoPreferences(preferences))
    await store.save()
  })
}

export function deleteNoteTodoPreferences(noteId: string): Promise<void> {
  return withConfigWrite(async () => {
    const store = await initStore()
    await store.delete(`${DESKTOP_NOTE_TODO_PREFERENCES_KEY_PREFIX}${noteId}`)
    await store.save()
  })
}

function normalizeAIPlatforms(platforms: AIPlatform[]): AIPlatform[] {
  const defaultsById = new Map(BUILT_IN_AI_PLATFORMS.map(platform => [platform.id, platform]))
  const normalized: AIPlatform[] = []
  for (const platform of platforms) {
    if (platform.isCustom) {
      normalized.push(platform)
      continue
    }
    const defaults = defaultsById.get(platform.id)
    if (defaults) {
      normalized.push({
        ...defaults,
        enabled: platform.enabled,
        sortOrder: platform.sortOrder ?? defaults.sortOrder,
        selectionToolbarAvailable: defaults.selectionToolbarAvailable ?? true,
        preload: platform.preload ?? defaults.preload ?? false,
      })
      defaultsById.delete(platform.id)
    }
  }
  normalized.push(...defaultsById.values())
  return normalized
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map((platform, index) => ({ ...platform, sortOrder: index + 1 }))
}

interface PlatformConfigState {
  ownerId: string | null
  initialOwnerId?: string
  profiles: Record<string, PlatformConfigProfile>
}

async function readPlatformConfigState(store: Store): Promise<PlatformConfigState> {
  return await store.get<PlatformConfigState>(STORAGE_KEYS.PLATFORM_CONFIG_SYNC) ?? { ownerId: null, profiles: {} }
}

async function writePlatformConfigState(store: Store, previous: PlatformConfigState, state: PlatformConfigState) {
  await store.set(STORAGE_KEYS.PLATFORM_CONFIG_SYNC, state)
  try {
    await store.save()
  }
  catch (error) {
    await store.set(STORAGE_KEYS.PLATFORM_CONFIG_SYNC, previous)
    throw error
  }
}

async function readLocalAIPlatforms(store: Store): Promise<AIPlatform[]> {
  const stored = await store.get<AIPlatform[]>(STORAGE_KEYS.AI_PLATFORMS)
  const platforms = stored ? normalizeAIPlatforms(stored) : [...BUILT_IN_AI_PLATFORMS]
  if (!stored || stored.length !== platforms.length || platforms.some((platform, index) => !samePlatformFields(platform, stored[index]))) {
    await store.set(STORAGE_KEYS.AI_PLATFORMS, platforms)
    await store.save()
  }
  return platforms
}

export function getAIPlatforms(): Promise<AIPlatform[]> {
  return withConfigWrite(async () => {
    const store = await initStore()
    const { ownerId, profiles } = await readPlatformConfigState(store)
    const profile = ownerId ? profiles[ownerId] : undefined
    return profile ? normalizeAIPlatforms(profile.platforms) : await readLocalAIPlatforms(store)
  })
}

export function selectPlatformConfigProfile(ownerId: string): Promise<boolean> {
  return withConfigWrite(async () => {
    const store = await initStore()
    const state = await readPlatformConfigState(store)
    if (state.ownerId === ownerId)
      return false
    const initialOwnerId = state.initialOwnerId ?? ownerId
    const profile = state.profiles[ownerId] ?? seedPlatformConfigProfile(initialOwnerId === ownerId
      ? await readLocalAIPlatforms(store)
      : [...BUILT_IN_AI_PLATFORMS])
    await writePlatformConfigState(store, state, { ownerId, initialOwnerId, profiles: { ...state.profiles, [ownerId]: profile } })
    return true
  })
}

export function releasePlatformConfigProfile(keepOwner?: string): Promise<boolean> {
  return withConfigWrite(async () => {
    const store = await initStore()
    const state = await readPlatformConfigState(store)
    if (!state.ownerId || state.ownerId === keepOwner)
      return false
    await writePlatformConfigState(store, state, { ...state, ownerId: null })
    return true
  })
}

export function getPendingPlatformConfigs(ownerId: string): Promise<PendingPlatform[]> {
  return withConfigWrite(async () => {
    const state = await readPlatformConfigState(await initStore())
    if (state.ownerId !== ownerId)
      throw new Error('Platform configuration account changed')
    return state.profiles[ownerId].rows.filter(row => row.dirty).map(({ id, updatedAt, settings, base }) => ({ id, updatedAt, settings, base }))
  })
}

export function applyPlatformConfigs(ownerId: string, rows: PlatformConfigRow[], sent?: PlatformConfigRow[]): Promise<boolean> {
  return withConfigWrite(async () => {
    const store = await initStore()
    const state = await readPlatformConfigState(store)
    if (state.ownerId !== ownerId)
      throw new Error('Platform configuration account changed')
    const profile = state.profiles[ownerId]
    const updated = mergePlatformConfigRows(profile, rows, sent)
    if (updated === profile)
      return false
    await writePlatformConfigState(store, state, { ...state, profiles: { ...state.profiles, [ownerId]: updated } })
    return true
  })
}

export async function watchPendingPlatformConfigs(onChange: () => void): Promise<() => void> {
  const store = await initStore()
  let active = true
  const stop = await watchStoreKey(store, STORAGE_KEYS.PLATFORM_CONFIG_SYNC, () => {
    void store.get<PlatformConfigState>(STORAGE_KEYS.PLATFORM_CONFIG_SYNC).then((state) => {
      if (active && state?.ownerId && state.profiles[state.ownerId]?.rows.some(row => row.dirty))
        onChange()
    }).catch(error => logger.warn('Could not read pending platform changes', error))
  })
  return () => {
    active = false
    stop()
  }
}

function mutateAIPlatforms(change: (platforms: AIPlatform[]) => AIPlatform[]): Promise<void> {
  return withConfigWrite(async () => {
    const store = await initStore()
    const state = await readPlatformConfigState(store)
    const { ownerId } = state
    if (ownerId) {
      const profile = state.profiles[ownerId]
      const platforms = normalizeAIPlatforms(profile.platforms)
      const updated = change(platforms)
      if (updated !== platforms) {
        const next = recordPlatformConfigChanges({ ...profile, platforms }, normalizeAIPlatforms(updated), Date.now())
        await writePlatformConfigState(store, state, { ...state, profiles: { ...state.profiles, [ownerId]: next } })
      }
    }
    else {
      const platforms = await readLocalAIPlatforms(store)
      const updated = change(platforms)
      if (updated !== platforms) {
        await store.set(STORAGE_KEYS.AI_PLATFORMS, updated)
        await store.save()
      }
    }
  })
}

export function saveAIPlatforms(platforms: AIPlatform[]): Promise<void> {
  return mutateAIPlatforms(() => platforms)
}

export async function addCustomPlatform(
  platform: Omit<AIPlatform, 'id' | 'isCustom' | 'sortOrder'>,
): Promise<AIPlatform> {
  const newPlatform: AIPlatform = {
    ...platform,
    id: `custom_${core.id.uuid()}`,
    isCustom: true,
    sortOrder: 0,
  }
  await mutateAIPlatforms((platforms) => {
    newPlatform.sortOrder = platforms.length + 1
    return [...platforms, newPlatform]
  })
  return newPlatform
}

export function updateAIPlatform(id: string, updates: Partial<AIPlatform>): Promise<void> {
  return mutateAIPlatforms(platforms => platforms.map(platform => platform.id === id ? { ...platform, ...updates } : platform))
}

export function deleteAIPlatform(id: string): Promise<void> {
  return mutateAIPlatforms(platforms => platforms.filter(platform => platform.id !== id || !platform.isCustom))
}

export function moveAIPlatform(id: string, direction: 'up' | 'down'): Promise<void> {
  return mutateAIPlatforms((platforms) => {
    const index = platforms.findIndex(platform => platform.id === id)
    const targetIndex = index + (direction === 'up' ? -1 : 1)
    if (index < 0 || targetIndex < 0 || targetIndex >= platforms.length)
      return platforms
    const reordered = [...platforms]
    const current = platforms[index]
    const target = platforms[targetIndex]
    reordered[index] = { ...target, sortOrder: current.sortOrder }
    reordered[targetIndex] = { ...current, sortOrder: target.sortOrder }
    return reordered
  })
}

/**
 * 获取翻译平台列表
 */
export async function getTranslationPlatforms(): Promise<TranslationPlatform[]> {
  try {
    const storeInstance = await initStore()
    const platforms = await storeInstance.get<TranslationPlatform[]>(
      STORAGE_KEYS.TRANSLATION_PLATFORMS,
    )

    if (!platforms) {
      await saveTranslationPlatforms(BUILT_IN_TRANSLATION_PLATFORMS)
      return [...BUILT_IN_TRANSLATION_PLATFORMS]
    }
    const defaultsById = new Map(
      BUILT_IN_TRANSLATION_PLATFORMS.map(platform => [platform.id, platform]),
    )

    let hasUpdates = false
    const normalized: TranslationPlatform[] = []

    for (const platform of platforms) {
      const defaults = defaultsById.get(platform.id)
      if (!defaults) {
        // 保留自定义或未知平台
        normalized.push(platform)
        continue
      }

      const merged: TranslationPlatform = {
        ...defaults,
        enabled: platform.enabled,
      }

      if (
        platform.name !== defaults.name
        || platform.url !== defaults.url
        || platform.icon !== defaults.icon
        || JSON.stringify(platform.supportLanguages) !== JSON.stringify(defaults.supportLanguages)
      ) {
        hasUpdates = true
      }

      normalized.push(merged)
      defaultsById.delete(platform.id)
    }

    if (defaultsById.size > 0) {
      for (const platform of defaultsById.values()) {
        normalized.push({ ...platform })
        hasUpdates = true
      }
    }

    if (hasUpdates) {
      await saveTranslationPlatforms(normalized)
    }

    return normalized
  }
  catch (error) {
    logger.error('Failed to get translation platforms', error)
    throw error
  }
}

/**
 * 保存翻译平台列表
 */
export async function saveTranslationPlatforms(platforms: TranslationPlatform[]): Promise<void> {
  try {
    const storeInstance = await initStore()
    await storeInstance.set(STORAGE_KEYS.TRANSLATION_PLATFORMS, platforms)
    await storeInstance.save()
  }
  catch (error) {
    logger.error('Failed to save translation platforms', error)
    throw error
  }
}

/**
 * 更新翻译平台
 */
export async function updateTranslationPlatform(
  id: string,
  updates: Partial<TranslationPlatform>,
): Promise<void> {
  try {
    const platforms = await getTranslationPlatforms()
    const index = platforms.findIndex(p => p.id === id)

    if (index !== -1) {
      platforms[index] = { ...platforms[index], ...updates }
      await saveTranslationPlatforms(platforms)
    }
  }
  catch (error) {
    logger.error('Failed to update translation platform', error)
    throw error
  }
}

/**
 * 重置所有配置到默认值
 */
export async function resetToDefaults(): Promise<void> {
  try {
    await saveConfig(DEFAULT_CONFIG)
    await saveAIPlatforms(BUILT_IN_AI_PLATFORMS)
    await saveTranslationPlatforms(BUILT_IN_TRANSLATION_PLATFORMS)
  }
  catch (error) {
    logger.error('Failed to reset to defaults', error)
    throw error
  }
}

/**
 * 导出配置（用于备份）
 */
export async function exportConfig(): Promise<string> {
  try {
    const config = await getConfig()
    const aiPlatforms = await getAIPlatforms()
    const translationPlatforms = await getTranslationPlatforms()

    return JSON.stringify(
      {
        config,
        aiPlatforms,
        translationPlatforms,
      },
      null,
      2,
    )
  }
  catch (error) {
    logger.error('Failed to export config', error)
    throw error
  }
}

/**
 * 导入配置（用于恢复备份）
 */
export async function importConfig(jsonString: string): Promise<void> {
  try {
    const data = JSON.parse(jsonString)

    if (data.config) {
      await saveConfig(data.config)
    }
    if (data.aiPlatforms) {
      await saveAIPlatforms(data.aiPlatforms)
    }
    if (data.translationPlatforms) {
      await saveTranslationPlatforms(data.translationPlatforms)
    }
  }
  catch (error) {
    logger.error('Failed to import config', error)
    throw error
  }
}
