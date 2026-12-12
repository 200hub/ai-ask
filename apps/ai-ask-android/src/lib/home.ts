import type { AIPlatform } from 'ai-ask-shared/platforms'

/**
 * 仅记录本机最近使用的平台编号，忽略损坏的偏好。
 * @param raw - 本机保存的 JSON
 * @param used - 本次点击的平台
 * @returns 从近到远、去重的编号
 * @example recentModels('[]', 'gemini')
 */
export function recentModels(raw: string | null, used?: string): string[] {
  let stored: unknown
  try {
    stored = JSON.parse(raw ?? '[]')
  }
  catch {
    stored = []
  }
  const ids = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  return [...new Set(used ? [used, ...ids] : ids)].slice(0, 100)
}

/**
 * 已用平台优先，剩余平台保持同步目录顺序。
 * @param platforms - 原始目录
 * @param recent - 本机最近记录
 * @returns 可直接访问的有序平台
 * @example modelOrder(platforms, ['gemini'])
 */
export function modelOrder(platforms: AIPlatform[], recent: string[]): AIPlatform[] {
  const rank = new Map(recent.map((id, index) => [id, index]))
  return platforms.filter(item => item.enabled).sort((a, b) =>
    (rank.get(a.id) ?? recent.length) - (rank.get(b.id) ?? recent.length) || a.sortOrder - b.sortOrder)
}
