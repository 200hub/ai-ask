import DesktopNotesSettings from '$lib/components/settings/DesktopNotesSettings.svelte'
import { desktopNotesStore } from '$lib/stores/desktop-notes.svelte'
import { resetPassword } from '$lib/utils/cloud-auth'
import { SupabaseSyncError } from 'ai-ask-shared/supabase-sync'
import { flushSync, mount, unmount } from 'svelte'
import { expect, it, vi } from 'vitest'

vi.mock('$lib/stores/config.svelte', () => ({ configStore: { config: {} } }))
vi.mock('$lib/stores/desktop-notes.svelte', () => ({
  desktopNotesStore: {
    activeNotes: [],
    session: { authenticated: false },
    refreshSession: vi.fn(),
    init: vi.fn().mockResolvedValue(undefined),
    signUp: vi.fn(),
  },
}))
vi.mock('$lib/utils/cloud-auth', () => ({ isCloudSyncAvailable: () => true, resetPassword: vi.fn() }))

it('offers login and password recovery instead of email confirmation after duplicate signup', async () => {
  vi.mocked(desktopNotesStore.signUp).mockRejectedValueOnce(new SupabaseSyncError('user_already_exists'))
  const target = document.createElement('div')
  document.body.append(target)
  const component = mount(DesktopNotesSettings, { target })
  try {
    const form = target.querySelector<HTMLFormElement>('.auth-form')!
    flushSync(() => form.querySelector<HTMLButtonElement>('.auth-tab:not(.active)')!.click())
    const email = form.querySelector<HTMLInputElement>('input[type=email]')!
    const password = form.querySelector<HTMLInputElement>('input[type=password]')!
    email.value = 'member@example.test'
    password.value = 'fixture-password'
    for (const input of [email, password])
      input.dispatchEvent(new Event('input', { bubbles: true }))
    form.requestSubmit()

    await vi.waitFor(() => expect(form.querySelector('[role=status]')?.textContent).toBe('该邮箱已注册，请直接登录或找回密码。'))
    expect(form.querySelector('.btn-primary')?.textContent?.trim()).toBe('登录')
    expect(email.value).toBe('member@example.test')
    expect(password.value).toBe('')
    expect(resetPassword).not.toHaveBeenCalled()
    form.querySelector<HTMLButtonElement>('.btn-secondary')!.click()
    expect(resetPassword).toHaveBeenCalledExactlyOnceWith(email.value)
  }
  finally {
    await unmount(component)
    target.remove()
  }
})
