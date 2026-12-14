import { beforeEach, expect, it, vi } from 'vitest'
import { confirmSignup, createPasswordRecovery, readRecoveryLink, readSignupLink } from './recovery'

const auth = vi.hoisted(() => ({ verifyOtp: vi.fn(), updateUser: vi.fn(), signOut: vi.fn() }))
vi.mock('@supabase/auth-js', () => ({
  AuthClient: class {
    verifyOtp = auth.verifyOtp
    updateUser = auth.updateUser
    signOut = auth.signOut
  },
}))

beforeEach(() => {
  vi.resetAllMocks()
  auth.verifyOtp.mockResolvedValue({ data: { session: {} }, error: null })
  auth.updateUser.mockResolvedValue({ error: null })
  auth.signOut.mockResolvedValue({ error: null })
})

it('accepts recovery tokens only in a recovery email fragment', () => {
  const page = 'https://example.test/reset-password/'
  expect(readRecoveryLink(new URL(`${page}#type=recovery&token_hash=fixture`))).toEqual({ token_hash: 'fixture' })
  expect(readRecoveryLink(new URL(`${page}#type=recovery&access_token=a&refresh_token=b`))).toEqual({ access_token: 'a', refresh_token: 'b' })
  for (const suffix of ['', '?type=recovery&token_hash=fixture', '#type=signup&token_hash=fixture', '#type=recovery&error=expired&token_hash=fixture'])
    expect(readRecoveryLink(new URL(page + suffix))).toBeNull()
})

it('only consumes the email link on submit and allows retry with a stronger password', async () => {
  const save = createPasswordRecovery({ token_hash: 'fixture' })
  expect(auth.verifyOtp).not.toHaveBeenCalled()
  auth.updateUser.mockResolvedValueOnce({ error: { code: 'weak_password' } })
  expect(await save('weak')).toBe('policy')
  expect(await save('valid example password')).toBeNull()
  expect(auth.verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: 'recovery', token_hash: 'fixture' })
  expect(auth.updateUser).toHaveBeenLastCalledWith({ password: 'valid example password' })
  expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' })
})

it('blocks password changes when the link has expired or the provider is rate limiting', async () => {
  const save = createPasswordRecovery({ token_hash: 'fixture' })
  auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: { status: 429 } })
  expect(await save('example password')).toBe('unavailable')
  auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: { status: 403, code: 'otp_expired' } })
  expect(await save('example password')).toBe('invalid')
  expect(auth.updateUser).not.toHaveBeenCalled()
})

it('confirms signup only on demand and never passes the signup token to password reset', async () => {
  const page = 'https://example.test/reset-password/'
  expect(readSignupLink(new URL(`${page}#type=recovery&token_hash=x`))).toBeNull()
  expect(readSignupLink(new URL(`${page}?type=signup&token_hash=x`))).toBeNull()
  expect(readSignupLink(new URL(`${page}#type=signup&token_hash=x`))).toBe('x')
  expect(auth.verifyOtp).not.toHaveBeenCalled()
  auth.verifyOtp.mockResolvedValueOnce({ data: { user: {} }, error: null })
  expect(await confirmSignup('x')).toBeNull()
  expect(auth.verifyOtp).toHaveBeenCalledExactlyOnceWith({ type: 'signup', token_hash: 'x' })
  expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' })
  expect(auth.updateUser).not.toHaveBeenCalled()
  auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: { status: 403 } })
  expect(await confirmSignup('x')).toBe('expired')
})
