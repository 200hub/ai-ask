import { apiClient } from '@h-ai/api-client'
import { afterEach, expect, it, vi } from 'vitest'
import { SupabaseSync } from './supabase-sync'

afterEach(() => {
  vi.unstubAllGlobals()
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
