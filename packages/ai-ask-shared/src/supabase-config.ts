/** 只在内置项目上展示其管理员邮箱，切换服务后沿用对应服务的找回流程。 */
export function recoveryContact(server: string): string | undefined {
  const project = import.meta.env.PUBLIC_SUPABASE_URL
  if (!project || !server || server.replace(/\/+$/, '') !== project.replace(/\/+$/, ''))
    return undefined
  return import.meta.env.PUBLIC_SUPABASE_RECOVERY_EMAIL?.trim() || undefined
}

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
