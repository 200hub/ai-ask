import { AuthClient } from '@supabase/auth-js'

type RecoveryError = 'unavailable' | 'invalid' | 'policy'
type RecoveryLink = { token_hash: string } | { access_token: string, refresh_token: string }

/** 注册确认与重置使用独立的凭据类型。 */
export function readSignupLink(url: URL) {
  const hash = new URLSearchParams(url.hash.slice(1))
  return hash.get('type') === 'signup' && !hash.has('error') ? hash.get('token_hash') || null : null
}

export async function confirmSignup(tokenHash: string) {
  const client = authClient()
  const { data, error } = await client.verifyOtp({ type: 'signup', token_hash: tokenHash })
  if (error || !data.user)
    return error && (!error.status || error.status === 429 || error.status >= 500) ? 'unavailable' as const : 'expired' as const
  await client.signOut({ scope: 'local' }).catch(() => {})
  return null
}

/** 只从片段中取恢复邮件的凭据；浏览器不会把片段发送到 GitHub Pages。 */
export function readRecoveryLink(url: URL): RecoveryLink | null {
  const hash = new URLSearchParams(url.hash.slice(1))
  if (hash.get('type') !== 'recovery' || hash.has('error'))
    return null
  const tokenHash = hash.get('token_hash')
  if (tokenHash)
    return { token_hash: tokenHash }
  const access = hash.get('access_token')
  const refresh = hash.get('refresh_token')
  return access && refresh ? { access_token: access, refresh_token: refresh } : null
}

function authClient() {
  return new AuthClient({
    url: `${import.meta.env.PUBLIC_SUPABASE_URL}/auth/v1`,
    headers: { apikey: import.meta.env.PUBLIC_SUPABASE_KEY },
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false,
  })
}

/** 让尚未升级的手机也能从浏览器向注册邮箱申请重置邮件。 */
export async function requestRecoveryEmail(email: string, redirectTo: string) {
  const { error } = await authClient().resetPasswordForEmail(email, { redirectTo })
  if (!error)
    return null
  if (error.status === 429)
    return 'rateLimited' as const
  return error.code === 'email_address_not_authorized' || error.code === 'email_provider_disabled' ? 'mailUnavailable' as const : 'unavailable' as const
}

/** 仅在手动提交后验证恢复凭据。密码策略拒绝后可在同一页面重试。 */
export function createPasswordRecovery(link: RecoveryLink) {
  const client = authClient()
  let authenticated = false
  return async (password: string): Promise<RecoveryError | null> => {
    if (!authenticated) {
      const { data, error } = 'token_hash' in link ? await client.verifyOtp({ ...link, type: 'recovery' }) : await client.setSession(link)
      if (error || !data.session)
        return error && (!error.status || error.status === 429 || error.status >= 500) ? 'unavailable' : 'invalid'
      authenticated = true
    }
    const { error } = await client.updateUser({ password })
    if (error) {
      if (error.code === 'weak_password' || error.code === 'same_password')
        return 'policy'
      if (error.status === 401 || error.status === 403)
        return 'invalid'
      return 'unavailable'
    }
    await client.signOut({ scope: 'local' }).catch(() => {})
    return null
  }
}
