import { createHmac } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { handleEmail } from '../supabase/functions/send-email/handler.js'

const settings = { secret: `v1,whsec_${btoa('test-secret')}`, key: 'fixture', from: 'test@example.test' }
function signed(action: string, age = 0, tamper = false) {
  const body = JSON.stringify({
    user: { email: 'recipient@example.test' },
    email_data: { email_action_type: action, token_hash: 'fixture+token', redirect_to: 'https://other.example.test' },
  })
  const time = Math.floor(Date.now() / 1000) - age
  const sig = createHmac('sha256', 'test-secret').update(`id.${time}.${body}`).digest('base64')
  return new Request('https://example.test', {
    method: 'POST',
    headers: { 'webhook-id': 'id', 'webhook-timestamp': String(time), 'webhook-signature': `v1,${sig}` },
    body: tamper ? `${body} ` : body,
  })
}

it.each(['signup', 'recovery'])('delivers signed %s to the fixed page', async (type) => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}))
  expect((await handleEmail(signed(type), settings, send)).status).toBe(200)
  const [url, options] = send.mock.calls[0]
  expect(url).toBe('https://api.resend.com/emails')
  expect(options?.headers).toMatchObject({ 'Idempotency-Key': 'ai-ask/id' })
  const mail = JSON.parse(String(options?.body))
  expect(mail.to).toEqual(['recipient@example.test'])
  expect(mail.text).toContain(`https://200hub.github.io/ai-ask/reset-password/#type=${type}&token_hash=fixture%2Btoken`)
  expect(mail.text).not.toContain('other.example.test')
})

it('blocks invalid requests before contacting the provider and redacts failures', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('sensitive', { status: 403 }))
  expect((await handleEmail(signed('signup', 301), settings, send)).status).toBe(401)
  expect((await handleEmail(signed('signup', 0, true), settings, send)).status).toBe(401)
  expect((await handleEmail(signed('invite'), settings, send)).status).toBe(400)
  expect(send).not.toHaveBeenCalled()
  const result = await handleEmail(signed('recovery'), settings, send)
  expect(result.status).toBe(502)
  expect(await result.text()).not.toContain('sensitive')
})
