<script lang='ts'>
  import type { passwordRecovery } from '../messages/zh-CN.json'
  import type { readRecoveryLink } from './recovery'
  import { confirmSignup, createPasswordRecovery, requestRecoveryEmail } from './recovery'

  const { signup, link, invalid, labels }: { signup: string | null, link: ReturnType<typeof readRecoveryLink>, invalid: boolean, labels: typeof passwordRecovery } = $props()
  const changePassword = $derived(link && createPasswordRecovery(link))
  let password = $state('')
  let confirmation = $state('')
  let busy = $state(false)
  let done = $state(false)
  let error = $state<keyof typeof labels | null>(null)
  let email = $state('')
  let mailStatus = $state<keyof typeof labels | null>(null)

  async function confirmEmail() {
    if (busy || !signup || done)
      return
    busy = true
    try {
      error = await confirmSignup(signup)
      done = !error
    }
    catch { error = 'unavailable' }
    finally { busy = false }
  }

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

<h1>{signup ? labels.confirmEmail : labels.title}</h1>
{#if signup}
  {#if done}
    <p role='status'>{labels.confirmed}</p>
  {:else}
    {#if error}<p role='alert'>{labels[error]}</p>{/if}
    <button type='button' onclick={confirmEmail} disabled={busy || error === 'expired'}>{labels.confirmEmail}</button>
  {/if}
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
