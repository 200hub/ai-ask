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

function normalizeDeletedAt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value
  }
  return null
}

function createDefaultDesktopNote(partial?: Partial<DesktopNote>): DesktopNote {
  const now = Date.now()

  // 兼容旧版数据迁移：从 sync.deleted + sync.issueNumber 等字段迁移
  const legacySync = partial?.sync as Record<string, unknown> | undefined
  let deletedAt = normalizeDeletedAt(partial?.deletedAt)
  if (deletedAt === null && legacySync?.deleted === true) {
    deletedAt = now // 旧版 deleted=true → 转为软删除时间戳
  }

  return {
    id: partial?.id ?? `note-${now}`,
    title: partial?.title ?? '',
    content: partial?.content ?? '',
    ...(partial?.kind === 'todo' ? { kind: 'todo' } : {}),
    color: normalizeDesktopNoteColor(partial?.color),
    visible: partial?.visible ?? true,
    bounds: normalizeDesktopNoteBounds(partial?.bounds),
    createdAt: partial?.createdAt ?? now,
    updatedAt: partial?.updatedAt ?? now,
    deletedAt,
    sync: normalizeDesktopNoteSync(partial?.sync),
  }
}

function normalizeDesktopNotes(value: unknown): DesktopNote[] {
  if (!Array.isArray(value)) {
    if (value !== undefined && value !== null)
      throw new Error('Desktop notes storage is invalid')
    return []
  }

  const normalized = value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null
      }

      const candidate = entry as Partial<DesktopNote>
      if (typeof candidate.id !== 'string' || candidate.id.trim().length === 0) {
        return null
      }

      return createDefaultDesktopNote(candidate)
    })
    .filter((item): item is DesktopNote => item !== null)

  // 以 id 去重：保留 updatedAt 更新的那条，避免重复 key 触发 Svelte each_key_duplicate
  const deduped = new Map<string, DesktopNote>()
  for (const note of normalized) {
    const existing = deduped.get(note.id)
    if (!existing || note.updatedAt >= existing.updatedAt) {
      deduped.set(note.id, note)
    }
  }

  return Array.from(deduped.values())
}

function normalizeProxyConfig(
  proxy: (ProxyConfig | { type?: string, host?: string, port?: string }) | null | undefined,
): ProxyConfig {
  if (!proxy) {
    return { type: 'system' }
  }

  const proxyType = (proxy as { type?: string }).type ?? 'system'

  if (proxyType === 'custom') {
    return {
      type: 'custom',
      host: (proxy as { host?: string }).host,
      port: (proxy as { port?: string }).port,
    }
  }

  if (proxyType === 'system') {
    return { type: 'system' }
  }

  // 旧版值（例如 none）迁移为系统代理。
  return { type: 'system' }
}

function normalizeIgnoredAppsConfig(value: unknown): string[] {
  const candidates: string[] = []

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string') {
        candidates.push(entry)
      }
      else if (entry != null) {
        candidates.push(String(entry))
      }
    }
  }
  else if (typeof value === 'string') {
    candidates.push(...value.split(/[\n,;]+/))
  }

  const seen = new Set<string>()
  const normalized: string[] = []

  for (const raw of candidates) {
    const trimmed = raw.trim()
    if (!trimmed) {
      continue
    }
    const key = trimmed.toLowerCase()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    normalized.push(trimmed)
  }

  return normalized
}

function normalizePositiveDuration(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed
    }
  }

  return fallback
}

function normalizeOptionalTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed
    }
  }

  return null
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false
  }

  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) {
      return false
    }
  }

  return true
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

    if (!config) {
      // 首次运行，返回默认配置
      await saveConfig(DEFAULT_CONFIG)
      return DEFAULT_CONFIG
    }
    if (typeof config !== 'object' || Array.isArray(config))
      throw new TypeError('Application configuration storage is invalid')

    // 合并默认配置（防止新增配置项时出现undefined）
    const rawConfig: Record<string, unknown> = { ...config }
    const previousServer = rawConfig.desktopNotesServerUrl
    delete rawConfig.desktopNotesServerUrl
    const merged: AppConfig = { ...DEFAULT_CONFIG, ...rawConfig }
    merged.proxy = normalizeProxyConfig(config?.proxy ?? merged.proxy)

    let needsSave = previousServer !== undefined
    if (previousServer && previousServer !== HAI_SYNC.DEFAULT_SERVER_URL) {
      merged.desktopNotesSyncEnabled = false
      merged.desktopNotesLastSyncedAt = null
    }
    for (const { kind } of GLOBAL_SHORTCUT_SETTINGS) {
      if (typeof merged[kind] !== 'string') {
        merged[kind] = DEFAULT_CONFIG[kind]
        needsSave = true
      }
    }

    const normalizedIgnored = normalizeIgnoredAppsConfig(
      rawConfig.selectionToolbarIgnoredApps ?? merged.selectionToolbarIgnoredApps,
    )
    if (!areStringArraysEqual(normalizedIgnored, merged.selectionToolbarIgnoredApps)) {
      merged.selectionToolbarIgnoredApps = normalizedIgnored
      needsSave = true
    }

    const normalizedDuration = normalizePositiveDuration(
      rawConfig.selectionToolbarTemporaryDisableDurationMs,
      DEFAULT_CONFIG.selectionToolbarTemporaryDisableDurationMs,
    )
    if (normalizedDuration !== merged.selectionToolbarTemporaryDisableDurationMs) {
      merged.selectionToolbarTemporaryDisableDurationMs = normalizedDuration
      needsSave = true
    }

    const normalizedUntil = normalizeOptionalTimestamp(
      rawConfig.selectionToolbarTemporaryDisabledUntil,
    )
    if (normalizedUntil !== merged.selectionToolbarTemporaryDisabledUntil) {
      merged.selectionToolbarTemporaryDisabledUntil = normalizedUntil
      needsSave = true
    }

    if (needsSave) {
      await saveConfig(merged)
    }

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
export async function saveConfig(config: AppConfig): Promise<void> {
  try {
    const storeInstance = await initStore()
    await storeInstance.set(STORAGE_KEYS.CONFIG, config)
    await storeInstance.save()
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
      await saveConfig(newConfig)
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

export async function watchDesktopNotes(onChange: () => void, options?: { includeBounds?: boolean }): Promise<() => void> {
  const storeInstance = await initStore()
  return storeInstance.onChange((key) => {
    if (key === STORAGE_KEYS.DESKTOP_NOTES || (options?.includeBounds !== false && key.startsWith(NOTE_BOUNDS_PREFIX))) {
      onChange()
    }
  })
}

/**
 * 保存桌面便签列表
 */
export async function saveDesktopNotePatches(patches: DesktopNotePatch[]): Promise<void> {
  await invoke('persist_desktop_note_patches', { patches })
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
      logger.warn('Ignoring invalid note bounds from storage', { noteId, raw })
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
  return store.onKeyChange<PlatformConfigState>(STORAGE_KEYS.PLATFORM_CONFIG_SYNC, (state) => {
    if (state?.ownerId && state.profiles[state.ownerId]?.rows.some(row => row.dirty))
      onChange()
  })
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
