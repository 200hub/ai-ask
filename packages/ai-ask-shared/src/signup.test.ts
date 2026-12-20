import { apiClient } from '@h-ai/api-client'
import { afterEach, expect, it, vi } from 'vitest'
import { SupabaseSync } from './supabase-sync'

afterEach(() => {
  vi.unstubAllGlobals()
})

it.each([
  { name: 'obfuscated repeat', body: { id: 'masked', identities: [], confirmation_sent_at: '2026-01-01T00:00:00Z' }, status: 200, code: 'user_already_exists' },
  { name: 'existing user', body: { error_code: 'user_already_exists' }, status: 422, code: 'user_already_exists' },
  { name: 'existing email', body: { error_code: 'email_exists' }, status: 422, code: 'user_already_exists' },
  { name: 'pending confirmation', body: { id: 'pending', identities: [{ provider: 'email' }] }, status: 200, code: 'email_not_confirmed' },
  { name: 'invitation', body: { id: 'invited', identities: [], invited_at: '2026-01-01T00:00:00Z' }, status: 200, code: 'email_not_confirmed' },
  { name: 'rate limit', body: { error_code: 'over_email_send_rate_limit' }, status: 429, code: 'over_email_send_rate_limit' },
])('distinguishes $name without a second signup or a stored session', async ({ body, status, code }) => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ mailer_autoconfirm: false }))
    .mockResolvedValueOnce(Response.json(body, { status }))
  vi.stubGlobal('fetch', fetcher)
  const storage = apiClient.tokenStorage.memory()
  const sync = new SupabaseSync('https://example.test', 'sb_publishable_test', storage)
  await expect(sync.authenticate('user@example.test', 'fixture-password', true)).rejects.toMatchObject({ code })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(await storage.getAccessToken()).toBeFalsy()
  expect(await storage.getRefreshToken()).toBeFalsy()
})

it.each([true, false])('requires email verification before persisting a signup session (auto-confirm %s)', async (automatic) => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ mailer_autoconfirm: automatic }))
    .mockResolvedValueOnce(Response.json({ id: 'pending' }))
  vi.stubGlobal('fetch', fetcher)
  const storage = apiClient.tokenStorage.memory()
  const sync = new SupabaseSync('https://example.test', 'sb_publishable_test', storage)
  await expect(sync.authenticate('user@example.test', 'fixture-password', true)).rejects.toMatchObject({
    code: automatic ? 'confirmation_disabled' : 'email_not_confirmed',
  })
  expect(fetcher).toHaveBeenCalledTimes(automatic ? 1 : 2)
  expect(await storage.getAccessToken()).toBeFalsy()
  expect(await storage.getRefreshToken()).toBeFalsy()
})
