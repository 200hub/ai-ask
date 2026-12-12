import type { GuardedPlatformWrite, PlatformConfigRow } from 'ai-ask-contract'
import type { AIPlatform } from './platforms'
import { PLATFORM_CONFIG_SYNC_BATCH_SIZE, platformConfigRowSchema, platformConfigSettingsSchema, platformConfigUrlSchema } from 'ai-ask-contract'
import { BUILT_IN_AI_PLATFORMS, DEFAULT_AI_PLATFORM_ICON } from './platforms'

export type PendingPlatform = PlatformConfigRow & { base?: PlatformConfigRow['settings'] }
type LocalConfigRow = PendingPlatform & { dirty: boolean }

export interface PlatformConfigProfile {
  platforms: AIPlatform[]
  rows: LocalConfigRow[]
}

const builtIns = new Map(BUILT_IN_AI_PLATFORMS.map(platform => [platform.id, platform]))

export function samePlatformFields<T extends object>(left: T | null | undefined, right: T | null | undefined): boolean {
  if (!left || !right)
    return left === right
  const keys = Object.keys({ ...left, ...right }) as (keyof T)[]
  return keys.every(key => left[key] === right[key])
}

function projectPlatform(platform: AIPlatform) {
  const { id, enabled, sortOrder, isCustom, preload = false } = platform
  const preferences = { enabled, sortOrder, preload }
  const settings = isCustom
    ? {
        ...preferences,
        isCustom,
        name: platform.name,
        url: platform.url,
        icon: platformConfigUrlSchema.safeParse(platform.icon).data,
        userAgent: platform.userAgent,
        selectionToolbarAvailable: platform.selectionToolbarAvailable,
      }
    : { ...preferences, isCustom }
  return platformConfigRowSchema.safeParse({ id, updatedAt: 0, settings }).data?.settings
}

/** 只为发生变化的记录分配版本，网络重试沿用已保存的版本。 */
export function recordPlatformConfigChanges(profile: PlatformConfigProfile, platforms: AIPlatform[], updatedAt: number): PlatformConfigProfile {
  const rows = new Map(profile.rows.map(row => [row.id, row]))
  const previous = new Map(profile.platforms.map(platform => [platform.id, projectPlatform(platform)]))
  for (const platform of platforms) {
    const { id } = platform
    const settings = projectPlatform(platform)
    if (settings && !samePlatformFields(settings, previous.get(id))) {
      const lastChange = rows.get(id)
      const base = lastChange?.dirty ? lastChange.base : previous.get(id)
      rows.set(id, { id, settings, base, updatedAt: Math.max(updatedAt, (lastChange?.updatedAt ?? -1) + 1), dirty: true })
    }
    previous.delete(id)
  }
  for (const [id, settings] of previous) {
    if (settings?.isCustom) {
      rows.set(id, { id, settings: null, updatedAt: Math.max(updatedAt, (rows.get(id)?.updatedAt ?? -1) + 1), dirty: true })
    }
  }
  return { platforms, rows: [...rows.values()] }
}

export function seedPlatformConfigProfile(platforms: AIPlatform[]): PlatformConfigProfile {
  // 设备首次加入时补充云端还没有的设置。已有云端设置优先于导入的本机设置。
  return recordPlatformConfigChanges({ platforms: BUILT_IN_AI_PLATFORMS, rows: [] }, platforms, 0)
}

function combineSettings(base: PendingPlatform['base'], local: PlatformConfigRow['settings'], remote: PlatformConfigRow['settings']) {
  if (!local || !remote)
    return null
  if (!base || base.isCustom !== local.isCustom || base.isCustom !== remote.isCustom)
    return remote
  const result: Record<string, unknown> = { ...remote }
  for (const key of Object.keys({ ...base, ...local })) {
    if (Reflect.get(remote, key) === Reflect.get(base, key))
      result[key] = Reflect.get(local, key)
  }
  return platformConfigSettingsSchema.parse(result)
}

/** 同一设置保留云端已确认值。其他字段可独立合并，写入前检查读取到的版本。 */
export async function synchronizePlatformRows(
  pending: readonly PendingPlatform[],
  reconcile: (changes: GuardedPlatformWrite[]) => Promise<PlatformConfigRow[]>,
) {
  let rows = await reconcile([])
  let current = new Map(rows.map(row => [row.id, row]))
  let remaining = [...pending]
  for (let attempt = 0; remaining.length && attempt < 4; attempt++) {
    const writes: GuardedPlatformWrite[] = []
    for (const row of remaining) {
      const remote = current.get(row.id)
      const settings = remote ? combineSettings(row.updatedAt === 0 ? undefined : row.base, row.settings, remote.settings) : row.settings
      if (remote && samePlatformFields(settings, remote.settings))
        continue
      const updatedAt = Math.max(row.updatedAt, (remote?.updatedAt ?? -1) + 1)
      if (!Number.isSafeInteger(updatedAt))
        throw new TypeError('Platform version exhausted')
      writes.push({ id: row.id, expectedUpdatedAt: remote?.updatedAt ?? null, updatedAt, settings })
    }
    const rejected = new Set<string>()
    for (let i = 0; i < writes.length; i += PLATFORM_CONFIG_SYNC_BATCH_SIZE) {
      const batch = writes.slice(i, i + PLATFORM_CONFIG_SYNC_BATCH_SIZE)
      rows = await reconcile(batch)
      current = new Map(rows.map(row => [row.id, row]))
      for (const write of batch) {
        const saved = current.get(write.id)
        if (!saved)
          throw new Error('Cloud did not acknowledge the platform version')
        if (!samePlatformFields(write.settings, saved.settings))
          rejected.add(write.id)
      }
    }
    remaining = remaining.filter(row => rejected.has(row.id))
  }
  if (remaining.length)
    throw new Error('Concurrent platform changes are still pending')
  return rows
}

export function mergePlatformConfigRows(profile: PlatformConfigProfile, incoming: PlatformConfigRow[], sent?: readonly PlatformConfigRow[]): PlatformConfigProfile {
  const rows = new Map(profile.rows.map(row => [row.id, row]))
  const platforms = new Map(profile.platforms.map(platform => [platform.id, platform]))
  let changed = false
  const snapshot = sent && new Map(sent.map(row => [row.id, row]))
  for (const remote of incoming) {
    let row: LocalConfigRow = { ...remote, dirty: false }
    const current = rows.get(row.id)
    const before = snapshot?.get(row.id)
    if (snapshot && current?.dirty && (!before || current.updatedAt !== before.updatedAt || !samePlatformFields(current.settings, before.settings))) {
      const settings = combineSettings(before?.settings ?? current.base, current.settings, remote.settings)
      if (!samePlatformFields(settings, remote.settings))
        row = { id: remote.id, updatedAt: Math.max(current.updatedAt, remote.updatedAt + 1), settings, base: remote.settings, dirty: true }
    }
    else if (!snapshot && current && row.settings !== null && (current.settings === null || current.updatedAt > row.updatedAt)) {
      continue
    }
    if (current && !current.dirty && current.updatedAt === row.updatedAt && samePlatformFields(current.settings, row.settings))
      continue
    rows.set(row.id, row)
    changed = true
    const platform = platforms.get(row.id)
    if (platform?.isCustom && !projectPlatform(platform))
      continue
    const builtIn = builtIns.get(row.id)
    if (!row.settings) {
      if (!builtIn)
        platforms.delete(row.id)
    }
    else if (row.settings.isCustom && !builtIn) {
      const icon = platform?.icon
      const localIcon = icon && !platformConfigUrlSchema.safeParse(icon).success ? icon : DEFAULT_AI_PLATFORM_ICON
      platforms.set(row.id, { ...row.settings, id: row.id, icon: row.settings.icon ?? localIcon })
    }
    else if (!row.settings.isCustom && builtIn) {
      platforms.set(row.id, { ...builtIn, ...row.settings })
    }
  }
  return changed ? { platforms: [...platforms.values()], rows: [...rows.values()] } : profile
}
