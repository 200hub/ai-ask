/** 接受公开项目密钥和旧项目的 anon JWT，阻止服务密钥进入客户端配置。 */
export function isSupabasePublishableKey(value: string): boolean {
  if (/^sb_publishable_[\w-]+$/.test(value))
    return true
  try {
    const [header, claims, signature, ...rest] = value.split('.')
    if (!header || !claims || !signature || rest.length)
      return false
    const payload: unknown = JSON.parse(atob(claims.replaceAll('-', '+').replaceAll('_', '/')))
    return Boolean(payload && typeof payload === 'object' && 'role' in payload && payload.role === 'anon')
  }
  catch {
    return false
  }
}
