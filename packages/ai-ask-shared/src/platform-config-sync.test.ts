import type { PlatformConfigRow } from 'ai-ask-contract'
import { expect, it } from 'vitest'
import { synchronizePlatformRows } from './platform-config-sync'

it('preserves confirmed overlapping preferences and merges independent ones even if another device wins during upload', async () => {
  const base = { isCustom: false as const, sortOrder: 1, enabled: true, preload: false }
  let cloud: PlatformConfigRow = { id: 'gemini', settings: base, updatedAt: 10 }
  let first = true
  const rows = await synchronizePlatformRows([{ ...cloud, settings: { ...base, preload: true, sortOrder: 3 }, updatedAt: 1000, base }], async ([change]) => {
    if (!change)
      return [cloud]
    if (first) {
      first = false
      cloud = { ...cloud, settings: { ...base, enabled: false, sortOrder: 5 }, updatedAt: 11 }
    }
    if (change.expectedUpdatedAt === cloud.updatedAt)
      cloud = { id: change.id, updatedAt: change.updatedAt, settings: change.settings }
    return [cloud]
  })
  expect(rows[0].settings).toEqual({ isCustom: false, sortOrder: 5, enabled: false, preload: true })
})
