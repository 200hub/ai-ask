<script lang='ts'>
  import type { Locale } from 'ai-ask-shared/i18n'
  import type { SyncProvider } from './library'
  import type { Workspace } from './workspace.svelte'
  import { Cloud, CloudAlert, CloudCheck, Globe2, LogOut, RefreshCw } from '@lucide/svelte'
  import { i18n, SUPPORTED_LOCALES } from 'ai-ask-shared/i18n'
  import { recoveryContact } from 'ai-ask-shared/supabase-config'
  import { passwordResetErrorKey, SupabaseSyncError } from 'ai-ask-shared/supabase-sync'
  import { untrack } from 'svelte'
  import { errorText } from './cloud'
  import { MOBILE } from './constants'

  const { workspace, setLocale }: { workspace: Workspace, setLocale: (locale: Locale) => Promise<void> } = $props()
  const t = i18n.t
  let address = $state(untrack(() => workspace.server))
  let provider = $state<SyncProvider>(untrack(() => workspace.syncSettings.provider))
  let publicKey = $state(untrack(() => workspace.syncSettings.publicKey))
  let email = $state('')
  let emailInput = $state<HTMLInputElement>()
  let password = $state('')
  let register = $state(false)
  let busy = $state(false)
  let error = $state('')
  let feedback = $state('')
  let dialog = $state<HTMLDialogElement>()
  const pending = $derived(workspace.library.notes.filter(note => note.dirty).length
    + workspace.library.platformConfig.rows.filter(row => row.dirty).length)
  let editingServer = $state(untrack(() => !workspace.server))
  const settingsChanged = $derived(provider !== workspace.syncSettings.provider || address.trim() !== workspace.server
    || (provider === 'supabase' && publicKey.trim() !== workspace.syncSettings.publicKey))
  const recoveryEmail = $derived(!settingsChanged && provider === 'supabase' && recoveryContact(workspace.server))
  const authLabel = $derived(workspace.syncSettings.provider === 'supabase'
    ? (register ? 'android.sync.registerSupabase' : 'android.sync.loginSupabase')
    : (register ? 'android.sync.register' : 'android.sync.login'))

  async function run(action: () => Promise<void>, fallback = 'android.saveFailed') {
    if (busy)
      return
    busy = true
    error = ''
    feedback = ''
    try {
      await action()
    }
    catch (failure) { error = errorText(failure, fallback) }
    finally { busy = false }
  }

  async function saveServer() {
    await run(async () => {
      await workspace.changeServer({ provider, server: address, publicKey })
      address = workspace.server
      publicKey = workspace.syncSettings.publicKey
      editingServer = !workspace.server
      feedback = t('android.sync.serverSaved')
    })
  }

  async function authenticate() {
    if (settingsChanged)
      return
    await run(async () => {
      try {
        await workspace.authenticate(email.trim(), password, register)
      }
      catch (cause) {
        if (!register || !(cause instanceof SupabaseSyncError) || cause.code !== 'email_not_confirmed')
          throw cause
        register = false
        feedback = t('android.sync.confirmEmail')
      }
      password = ''
    }, 'android.sync.authFailed')
  }

  async function requestReset() {
    if (busy || settingsChanged || !emailInput?.reportValidity())
      return
    const recipient = email.trim()
    await run(async () => {
      try {
        await workspace.resetPassword(recipient)
        feedback = i18n.format('desktopNotes.auth.resetEmailSent', { email: recipient })
      }
      catch (cause) {
        error = cause instanceof SupabaseSyncError ? t(passwordResetErrorKey(cause)) : errorText(cause, 'desktopNotes.auth.resetFailed')
      }
    })
  }
</script>

<section class='sync-page' aria-labelledby='sync-title'>
  <div class='section-heading'><h1 id='sync-title'>{t('android.tabs.sync')}</h1></div>
  {#if error}<p class='notice error' role='alert'>{error}</p>{/if}
  {#if feedback}<p class='notice' role='status'>{feedback}</p>{/if}
  {#if workspace.syncError}<p class='notice error' role='alert'>{workspace.syncError}</p>{/if}

  {#if workspace.account}
    <div class='sync-status card'>
      <span class='sync-icon' class:warn={workspace.syncError}>
        {#if workspace.syncError}<CloudAlert size={26} />{:else}<CloudCheck size={26} />{/if}
      </span>
      <div class='sync-account'>
        <h2>{t('android.sync.connected')}</h2>
        <span>{workspace.account.email}</span>
      </div>
      {#if pending > 0}<small class='status-label'>{i18n.format('android.sync.pending', { count: pending })}</small>{/if}
      {#if workspace.library.syncedAt}
        <p class='last-synced'>{i18n.format('android.sync.last', { time: new Intl.DateTimeFormat(i18n.locale.get(), { dateStyle: 'short', timeStyle: 'short' }).format(workspace.library.syncedAt) })}</p>
      {/if}
      <button type='button' class='primary full-width' disabled={workspace.syncing || busy} onclick={() => { void workspace.sync() }}><RefreshCw size={18} />{t(workspace.syncing ? 'android.sync.syncing' : 'android.sync.now')}</button>
    </div>
  {/if}

  <details class='card server-options' bind:open={editingServer}>
    <summary>{t('android.sync.server')}<span>{workspace.syncSettings.provider === 'hai' ? 'Hai Serv' : 'Supabase'}</span></summary>
    <form class='form' onsubmit={(event) => {
      event.preventDefault()
      if (workspace.account)
        dialog?.showModal()
      else
        void saveServer()
    }}>
      <label>{t('android.sync.provider')}
        <select bind:value={provider}>
          <option value='supabase'>Supabase</option>
          <option value='hai'>Hai Serv</option>
        </select>
      </label>
      <label>{t('android.sync.server')}
        <input type='url' bind:value={address} placeholder={provider === 'supabase' ? 'https://project.supabase.co' : 'https://example.com/api/v1'} autocapitalize='off' spellcheck='false' />
      </label>
      {#if provider === 'supabase'}
        <label>{t('android.sync.publicKey')}<input type='password' bind:value={publicKey} placeholder='sb_publishable_…' autocomplete='off' autocapitalize='off' /></label>
      {/if}
      <button class='secondary' disabled={busy || !settingsChanged}>{t('android.sync.saveServer')}</button>
    </form>
  </details>

  {#if !workspace.account}
    <form class='card form' onsubmit={(event) => {
      event.preventDefault()
      void authenticate()
    }}>
      <h2 class='form-title'><Cloud size={20} />{t(authLabel)}</h2>
      <p class='field-help'>{t(settingsChanged ? 'android.sync.saveBeforeLogin' : 'android.sync.localImport')}</p>
      <label>{t('android.sync.email')}<input type='email' required bind:this={emailInput} bind:value={email} autocomplete='username' autocapitalize='off' disabled={busy} /></label>
      <label>{t('android.sync.password')}<input type='password' required bind:value={password} minlength={register ? MOBILE.passwordMin : undefined} maxlength={MOBILE.passwordMax} autocomplete={register ? 'new-password' : 'current-password'} /></label>
      <button class='primary' disabled={busy || !workspace.server || settingsChanged}>{t(authLabel)}</button>
      {#if !register && recoveryEmail}
        <p class='field-help'>{i18n.format('passwordRecovery.contactAdmin', { email: recoveryEmail })}</p>
      {:else if !register}
        <button type='button' class='text-button' onclick={requestReset} disabled={busy || !workspace.server || settingsChanged}>{t('desktopNotes.auth.forgotPassword')}</button>
      {/if}
      <button type='button' class='text-button' disabled={busy} onclick={() => {
        register = !register
        error = ''
      }}>{t(register ? 'android.sync.useExisting' : 'android.sync.createAccount')}</button>
    </form>
  {/if}

  <div class='card form'>
    <label><span class='form-title'><Globe2 size={18} />{t('android.language')}</span>
      <select value={i18n.locale.get()} onchange={(event) => {
        const locale = SUPPORTED_LOCALES.find(item => item.code === event.currentTarget.value)
        if (locale)
          void run(() => setLocale(locale.code))
      }}>
        {#each SUPPORTED_LOCALES as locale (locale.code)}
          <option value={locale.code}>{locale.nativeName}</option>
        {/each}
      </select>
    </label>
    {#if workspace.account}
      <button type='button' class='secondary' disabled={busy} onclick={() => run(() => workspace.signOut(), 'android.sync.signOutFailed')}><LogOut size={18} />{t('android.sync.signOut')}</button>
    {/if}
  </div>
  <dialog bind:this={dialog} aria-labelledby='change-server-title'>
    <h2 id='change-server-title'>{t('android.sync.confirmServer')}</h2>
    <div class='dialog-actions'>
      <button type='button' class='secondary' onclick={() => dialog?.close()}>{t('android.cancel')}</button>
      <button type='button' class='primary' onclick={() => {
        dialog?.close()
        void saveServer()
      }}>{t('android.sync.saveServer')}</button>
    </div>
  </dialog>
</section>
