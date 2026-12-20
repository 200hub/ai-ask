import { Buffer } from 'node:buffer'
import { isSupabasePublishableKey } from 'ai-ask-shared/supabase-config'
import { expect, it } from 'vitest'
import { validateSettings } from '../src/lib/cloud'

function legacyKey(role: string) {
  const claims = Buffer.from(JSON.stringify({ role })).toString('base64url')
  return `fixture.${claims}.signature`
}

it('only accepts Supabase publishable keys for distributed clients', () => {
  expect(isSupabasePublishableKey('sb_publishable_testing')).toBe(true)
  expect(isSupabasePublishableKey(legacyKey('anon'))).toBe(false)
  expect(isSupabasePublishableKey('sb_secret_testing')).toBe(false)
  expect(isSupabasePublishableKey(legacyKey('service_role'))).toBe(false)
})

it('rejects obsolete project keys before Android connects', () => {
  const settings = { provider: 'supabase', server: 'https://sync.example.test', publicKey: 'sb_publishable_test' } as const
  expect(validateSettings(settings)).toEqual(settings)
  for (const publicKey of [legacyKey('anon'), legacyKey('service_role'), 'sb_secret_test', 'sb_publishable_', '']) {
    expect(() => validateSettings({ ...settings, publicKey })).toThrow('android.sync.invalidPublicKey')
  }
})
