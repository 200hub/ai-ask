import { Buffer } from 'node:buffer'
import { isSupabasePublishableKey } from 'ai-ask-shared/supabase-config'
import { expect, it } from 'vitest'

function legacyKey(role: string) {
  const claims = Buffer.from(JSON.stringify({ role })).toString('base64url')
  return `fixture.${claims}.signature`
}

it('only accepts keys intended for distributed clients', () => {
  expect(isSupabasePublishableKey('sb_publishable_testing')).toBe(true)
  expect(isSupabasePublishableKey(legacyKey('anon'))).toBe(true)
  expect(isSupabasePublishableKey('sb_secret_testing')).toBe(false)
  expect(isSupabasePublishableKey(legacyKey('service_role'))).toBe(false)
})
