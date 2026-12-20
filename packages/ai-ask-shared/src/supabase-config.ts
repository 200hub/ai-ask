/**
 * 只允许客户端公开参数使用 Publishable Key，构建和运行时共用同一校验。
 * @example isSupabasePublishableKey('sb_publishable_example') // true
 */
export function isSupabasePublishableKey(value: string): boolean {
  return /^sb_publishable_[\w-]+$/.test(value)
}
