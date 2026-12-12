import type { PlatformConfigRow } from 'ai-ask-contract'
import type { AIPlatform } from './platforms'
import { platformConfigRowSchema, platformConfigUrlSchema } from 'ai-ask-contract'
import { BUILT_IN_AI_PLATFORMS, DEFAULT_AI_PLATFORM_ICON } from './platforms'

type LocalConfigRow = PlatformConfigRow & { dirty: boolean }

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
      rows.set(id, { id, settings, updatedAt: Math.max(updatedAt, (lastChange?.updatedAt ?? -1) + 1), dirty: true })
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

export function mergePlatformConfigRows(profile: PlatformConfigProfile, incoming: PlatformConfigRow[]): PlatformConfigProfile {
  const rows = new Map(profile.rows.map(row => [row.id, row]))
  const platforms = new Map(profile.platforms.map(platform => [platform.id, platform]))
  let changed = false
  for (const row of incoming) {
    const current = rows.get(row.id)
    if (current && row.settings !== null && (current.settings === null || current.updatedAt > row.updatedAt))
      continue
    if (current && !current.dirty && current.updatedAt === row.updatedAt && samePlatformFields(current.settings, row.settings))
      continue
    rows.set(row.id, { ...row, dirty: false })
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
