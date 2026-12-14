interface Settings {
  secret?: string
  key?: string
  from?: string
}

function failure(status: number) {
  return Response.json({ error: { http_code: status, message: 'Email delivery failed' } }, { status })
}

function decode(encoded: string) {
  return Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
}

/** 使用原始正文验证 Standard Webhooks 签名，拒绝过期请求。 */
async function verify(request: Request, body: string, secret: string) {
  const id = request.headers.get('webhook-id')
  const time = request.headers.get('webhook-timestamp')
  const signatures = request.headers.get('webhook-signature')
  if (!id || !time || !signatures || !/^\d+$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > 300)
    return null
  const key = await crypto.subtle.importKey('raw', decode(secret.replace(/^v1,whsec_/, '')), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const message = new TextEncoder().encode(`${id}.${time}.${body}`)
  for (const item of signatures.split(' ')) {
    if (item.startsWith('v1,') && await crypto.subtle.verify('HMAC', key, decode(item.slice(3)), message))
      return id
  }
  return null
}

export async function handleEmail(request: Request, { secret, key, from }: Settings, send = fetch) {
  if (request.method !== 'POST')
    return failure(405)
  if (!secret || !key || !from)
    return failure(503)
  const body = await request.text()
  const id = await verify(request, body, secret).catch(() => null)
  if (!id)
    return failure(401)
  try {
    const { user, email_data: data } = JSON.parse(body)
    const action = data?.email_action_type
    const token = data?.token_hash
    if ((action !== 'signup' && action !== 'recovery') || typeof token !== 'string' || !token || typeof user?.email !== 'string' || !user.email)
      return failure(400)

    // 固定目标站点，忽略客户端传入的重定向地址。链接片段只在浏览器中读取。
    const url = new URL('https://200hub.github.io/ai-ask/reset-password/')
    url.hash = new URLSearchParams({ type: action, token_hash: token }).toString()
    const title = action === 'signup' ? '确认 AI Ask 注册邮箱 / Confirm email' : '重置 AI Ask 密码 / Reset password'
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `ai-ask/${id}`,
      },
      body: JSON.stringify({
        from,
        to: [user.email],
        subject: title,
        text: `${title}\n\n${url.href}\n\n如非本人操作，请忽略此邮件。请勿转发链接。\nIf you did not request this, ignore this email. Do not share the link.`,
      }),
      signal: AbortSignal.timeout(4000),
    })
    return response.ok ? Response.json({}) : failure(502)
  }
  catch {
    return failure(502)
  }
}
