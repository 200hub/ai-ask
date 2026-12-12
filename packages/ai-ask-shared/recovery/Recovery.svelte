<script lang='ts'>
  import type { passwordRecovery } from '../messages/zh-CN.json'
  import type { readRecoveryLink } from './recovery'
  import { recoveryContact } from '../src/supabase-config'
  import { createPasswordRecovery, requestRecoveryEmail } from './recovery'

  const { link, invalid, labels }: { link: ReturnType<typeof readRecoveryLink>, invalid: boolean, labels: typeof passwordRecovery } = $props()
  const changePassword = $derived(link && createPasswordRecovery(link))
  const recoveryEmail = recoveryContact(import.meta.env.PUBLIC_SUPABASE_URL)
  let password = $state('')
  let confirmation = $state('')
  let busy = $state(false)
  let done = $state(false)
  let error = $state<keyof typeof labels | null>(null)
  let email = $state('')
  let mailStatus = $state<keyof typeof labels | null>(null)

  async function requestEmail(event: SubmitEvent) {
    event.preventDefault()
    if (busy)
      return
    busy = true
    mailStatus = null
    try {
      mailStatus = await requestRecoveryEmail(email.trim(), location.origin + location.pathname) ?? 'checkInbox'
    }
    catch { mailStatus = 'unavailable' }
    finally { busy = false }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!changePassword || busy || done)
      return
    if (password !== confirmation) {
      error = 'mismatch'
      return
    }
    busy = true
    error = null
    try {
      error = await changePassword(password)
      if (!error) {
        password = confirmation = ''
        done = true
      }
    }
    catch { error = 'unavailable' }
    finally { busy = false }
  }
</script>

<h1>{labels.title}</h1>
{#if (!link || error === 'invalid') && recoveryEmail}
  {#if invalid || error === 'invalid'}<p role='alert'>{labels.expired}</p>{/if}
  <p>{labels.contactAdmin.replace('{email}', recoveryEmail)}</p>
{:else if !link || error === 'invalid'}
  <form onsubmit={requestEmail}>
    {#if invalid || error === 'invalid'}<p role='alert'>{labels.invalid}</p>{/if}
    <label>{labels.email}<input type='email' bind:value={email} autocomplete='email' autocapitalize='none' required disabled={busy} /></label>
    <button type='submit' disabled={busy}>{labels.send}</button>
    {#if mailStatus}<p role={mailStatus === 'checkInbox' ? 'status' : 'alert'}>{labels[mailStatus]}</p>{/if}
  </form>
{:else if done}
  <p role='status'>{labels.done}</p>
{:else}
  <form onsubmit={submit}>
    <label>{labels.password}<input type='password' bind:value={password} autocomplete='new-password' required disabled={busy} /></label>
    <label>{labels.confirm}<input type='password' bind:value={confirmation} autocomplete='new-password' required disabled={busy} /></label>
    {#if error}<p role='alert'>{labels[error]}</p>{/if}
    <button type='submit' disabled={busy}>{labels.submit}</button>
  </form>
{/if}
