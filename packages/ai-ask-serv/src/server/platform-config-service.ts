import type { DmlOperations } from '@h-ai/reldb'
import type { PlatformConfigRow } from 'ai-ask-contract'
import { core, HaiCommonError } from '@h-ai/core'
import { reldb } from '@h-ai/reldb'
import { platformConfigRowSchema } from 'ai-ask-contract'
import { serverM } from './messages.js'

export function initializePlatformConfigs() {
  return reldb.prepareSchema('ai-ask:platform-configs', ({ sql }) => sql.execute(`CREATE TABLE IF NOT EXISTS ai_ask_platform_configs (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    updated_at BIGINT NOT NULL,
    deleted INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (user_id, id)
  )`))
}

async function listPlatformConfigs(userId: string, sql: Pick<DmlOperations, 'query'>) {
  const result = await sql.query<{ id: string, payload: string }>(
    'SELECT id, payload FROM ai_ask_platform_configs WHERE user_id = ? ORDER BY id',
    [userId],
  )
  if (!result.success)
    return result
  const rows: PlatformConfigRow[] = []
  for (const { id, payload } of result.data) {
    let value: unknown
    try {
      value = JSON.parse(payload)
    }
    catch {
      return core.err(HaiCommonError.INTERNAL_ERROR, serverM('platforms.invalidStoredData'), { stage: 'json' })
    }
    const parsed = platformConfigRowSchema.safeParse(value)
    if (!parsed.success || parsed.data.id !== id)
      return core.err(HaiCommonError.INTERNAL_ERROR, serverM('platforms.invalidStoredData'), { stage: 'validation' })
    rows.push(parsed.data)
  }
  return core.ok(rows)
}

export function syncPlatformConfigs(userId: string, changes: (PlatformConfigRow & { expectedUpdatedAt?: number | null })[]) {
  if (changes.length === 0)
    return listPlatformConfigs(userId, reldb.sql)
  return reldb.tx.wrapResult(async (tx) => {
    for (const { expectedUpdatedAt, ...row } of changes) {
      if (expectedUpdatedAt !== undefined) {
        const fields = [row.updatedAt, row.settings === null ? 1 : 0, JSON.stringify(row)]
        const saved = expectedUpdatedAt === null
          ? await tx.execute('INSERT INTO ai_ask_platform_configs (user_id, id, updated_at, deleted, payload) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, id) DO NOTHING', [userId, row.id, ...fields])
          : await tx.execute('UPDATE ai_ask_platform_configs SET updated_at = ?, deleted = ?, payload = ? WHERE user_id = ? AND id = ? AND deleted = 0 AND updated_at = ? AND updated_at < ?', [...fields, userId, row.id, expectedUpdatedAt, row.updatedAt])
        if (!saved.success)
          return saved
        continue
      }
      // 旧设备仍可能持有已删除的自定义平台，保留墓碑防止重新创建旧 ID。
      const saved = await tx.execute(`
        INSERT INTO ai_ask_platform_configs (user_id, id, updated_at, deleted, payload)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, id) DO UPDATE SET
          updated_at = excluded.updated_at,
          deleted = excluded.deleted,
          payload = excluded.payload
        WHERE ai_ask_platform_configs.deleted = 0
          AND (excluded.deleted = 1 OR excluded.updated_at > ai_ask_platform_configs.updated_at)
      `, [userId, row.id, row.updatedAt, row.settings === null ? 1 : 0, JSON.stringify(row)])
      if (!saved.success)
        return saved
    }
    return listPlatformConfigs(userId, tx)
  })
}
