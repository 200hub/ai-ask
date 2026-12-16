import { Buffer } from 'node:buffer'
import { apiClient } from '@h-ai/api-client'
import { afterEach, expect, it, vi } from 'vitest'
import { SupabaseSync } from './supabase-sync'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('stores the rotated tokens before a failed user lookup and restores them after restart', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const now = Math.floor(Date.now() / 1000)
  const storage = apiClient.tokenStorage.memory()
  const open = () => new SupabaseSync('https://example.test', 'sb_publishable_test', storage)
  const user = { id: 'fixture', email: 'user@example.test' }
  function session(index: number) {
    const exp = now + index * 3600
    const claims = Buffer.from(JSON.stringify({ exp, sub: user.id })).toString('base64url')
    return {
      user,
      access_token: `eyJhbGciOiJIUzI1NiJ9.${claims}.AAAA`,
      refresh_token: `refresh-${index}`,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: exp,
    }
  }
  let available = false
  let refreshes = 0
  let lookups = 0
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.searchParams.get('grant_type') === 'password')
      return Response.json(session(1))
    if (url.searchParams.get('grant_type') === 'refresh_token') {
      refreshes++
      return Response.json(session(2))
    }
    if (url.pathname.endsWith('/user')) {
      lookups++
      return available ? Response.json(user) : Response.json({ message: 'Unavailable' }, { status: 500 })
    }
    if (url.pathname.endsWith('/logout'))
      return new Response(null, { status: 204 })
    throw new Error('Unexpected request')
  })
  const sync = open()
  await sync.authenticate(user.email, 'fixture-password', false)
  expect(await storage.getRefreshToken()).toBe('refresh-1')
  vi.setSystemTime((now + 3610) * 1000)
  await expect(sync.currentUser()).rejects.toThrow()
  expect(lookups).toBeGreaterThan(0)
  expect(await storage.getAccessToken()).toBe(session(2).access_token)
  expect(await storage.getRefreshToken()).toBe('refresh-2')
  available = true
  const restored = open()
  await expect(restored.currentUser()).resolves.toEqual(user)
  expect(refreshes).toBe(1)
  await restored.signOut()
  expect(await storage.getAccessToken()).toBeFalsy()
  expect(await storage.getRefreshToken()).toBeFalsy()
})
