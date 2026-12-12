import { afterEach, expect, it, vi } from 'vitest'
import { recoveryContact } from './supabase-config'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('shows the administrator only for the configured project', () => {
  vi.stubEnv('PUBLIC_SUPABASE_URL', 'https://sync.example.test/')
  vi.stubEnv('PUBLIC_SUPABASE_RECOVERY_EMAIL', 'support@example.test')
  expect(recoveryContact('https://sync.example.test')).toBe('support@example.test')
  expect(recoveryContact('https://sync.example.test/')).toBe('support@example.test')
  expect(recoveryContact('https://sync.example.test/api/v1')).toBeUndefined()
  expect(recoveryContact('https://alternate.example.test')).toBeUndefined()
  expect(recoveryContact('')).toBeUndefined()
})

it('retains email recovery when no administrator is configured', () => {
  vi.stubEnv('PUBLIC_SUPABASE_URL', 'https://sync.example.test')
  vi.stubEnv('PUBLIC_SUPABASE_RECOVERY_EMAIL', '')
  expect(recoveryContact('https://sync.example.test')).toBeUndefined()
})
