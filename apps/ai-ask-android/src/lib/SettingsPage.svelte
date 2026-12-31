<script lang='ts'>
  import type { Locale } from 'ai-ask-shared/i18n'
  import type { Workspace } from './workspace.svelte'
  import { Cloud, CloudAlert, CloudCheck, CloudOff, Globe2, Languages, LogOut, Palette, RefreshCw } from '@lucide/svelte'
  import { i18n, SUPPORTED_LOCALES } from 'ai-ask-shared/i18n'
  import { passwordResetErrorKey, SupabaseSyncError } from 'ai-ask-shared/supabase-sync'
  import ThemePicker from 'ai-ask-shared/theme-picker'
  import { errorText } from './cloud'
  import { MOBILE } from './constants'
  import { appearance } from './theme.svelte'
  import { translationPreferences } from './translation.svelte'
  import TranslatorSelect from './TranslatorSelect.svelte'
  import VersionInfo from './VersionInfo.svelte'

  const { workspace, setLocale }: { workspace: Workspace, setLocale: (locale: Locale) => Promise<void> } = $props()
  const t = i18n.t
  let email = $state('')
  let emailInput = $state<HTMLInputElement>()
  let password = $state('')
  let register = $state(false)
  let busy = $state(false)
  let error = $state('')
  let feedback = $state('')
  const pending = $derived(workspace.library.notes.filter(note => note.dirty).length
    + workspace.library.platformConfig.rows.filter(row => row.dirty).length)
  const authLabel = $derived(register ? 'android.sync.register' : 'android.sync.login')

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

  async function authenticate() {
    await run(async () => {
      try {
        await workspace.authenticate(email.trim(), password, register)
      }
      catch (cause) {
        if (!register || !(cause instanceof SupabaseSyncError))
          throw cause
        if (cause.code === 'user_already_exists')
          feedback = t('desktopNotes.auth.emailAlreadyRegistered')
        else if (cause.code === 'email_not_confirmed')
          feedback = t('android.sync.confirmEmail')
        else
          throw cause
        register = false
      }
      password = ''
    }, 'android.sync.authFailed')
  }

  async function requestReset() {
    if (busy || !emailInput?.reportValidity())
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

<section aria-labelledby='settings-title'>
  <div class='section-heading'><h1 id='settings-title'>{t('settings.title')}</h1></div>
  {#if error}<p class='notice error' role='alert'>{error}</p>{/if}
  {#if feedback}<p class='notice' role='status'>{feedback}</p>{/if}
  {#if workspace.syncError}<p class='notice error' role='alert'>{workspace.syncError}</p>{/if}

  <h2>{t('settings.sync')}</h2>
  <p class='field-help'>{t('desktopNotes.sync.enabledDescription')}</p>
  {#if workspace.account}
    <div class='sync-status card'>
      <span class='sync-icon' class:warn={workspace.syncError}>
        {#if !workspace.syncEnabled}<CloudOff size={26} />{:else if workspace.syncError}<CloudAlert size={26} />{:else}<CloudCheck size={26} />{/if}
      </span>
      <div class='sync-account'>
        <h2>{t('android.sync.connected')}</h2>
        <span>{workspace.account.email}</span>
      </div>
      <label class='full-width sync-switch'>
        {t('desktopNotes.sync.enabled')}
        <input class='switch' type='checkbox' role='switch' checked={workspace.syncEnabled} disabled={busy || workspace.syncing}
          onchange={(e) => {
            const enabled = e.currentTarget.checked
            e.currentTarget.checked = workspace.syncEnabled
            void run(() => workspace.setSyncEnabled(enabled))
          }} />
      </label>
      {#if pending > 0}<small class='status-label'>{i18n.format('android.sync.pending', { count: pending })}</small>{/if}
      {#if workspace.library.syncedAt}
        <p class='last-synced'>{i18n.format('android.sync.last', { time: new Intl.DateTimeFormat(i18n.locale.get(), { dateStyle: 'short', timeStyle: 'short' }).format(workspace.library.syncedAt) })}</p>
      {/if}
      <button type='button' class='primary full-width' disabled={!workspace.syncEnabled || workspace.syncing || busy} onclick={() => { void workspace.sync() }}><RefreshCw size={18} />{t(workspace.syncing ? 'android.sync.syncing' : 'android.sync.now')}</button>
      <button type='button' class='secondary full-width' disabled={busy} onclick={() => run(() => workspace.signOut(), 'android.sync.signOutFailed')}><LogOut size={18} />{t('android.sync.signOut')}</button>
    </div>
  {/if}

  {#if !workspace.account}
    <form class='card form' onsubmit={(event) => {
      event.preventDefault()
      void authenticate()
    }}>
      <h2 class='form-title'><Cloud size={20} />{t('desktopNotes.sync.title')}</h2>
      <p class='field-help'>{t('android.sync.localImport')}</p>
      <label>{t('android.sync.email')}<input type='email' required bind:this={emailInput} bind:value={email} autocomplete='username' autocapitalize='off' disabled={busy} /></label>
      <label>{t('android.sync.password')}<input type='password' required bind:value={password} minlength={register ? MOBILE.passwordMin : undefined} maxlength={MOBILE.passwordMax} autocomplete={register ? 'new-password' : 'current-password'} /></label>
      <button class='primary' disabled={busy || !workspace.server}>{t(authLabel)}</button>
      <div class='auth-actions'>
        {#if !register}
          <button type='button' class='text-button' onclick={requestReset} disabled={busy || !workspace.server}>{t('desktopNotes.auth.forgotPassword')}</button>
        {/if}
        <button type='button' class='text-button' disabled={busy} onclick={() => {
          register = !register
          error = ''
          feedback = ''
        }}>{t(register ? 'android.sync.useExisting' : 'android.sync.createAccount')}</button>
      </div>
    </form>
  {/if}

  <div class='card form'>
    <div class='appearance'>
      <span class='form-title'><Palette size={18} />{t('general.theme')}</span>
      <ThemePicker value={appearance.theme} disabled={busy} onselect={theme => run(() => appearance.set(theme))} />
    </div>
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
    {#if translationPreferences.ready}
      <label><span class='form-title'><Languages size={18} />{t('translationSettings.defaultTranslator')}</span>
        <TranslatorSelect value={translationPreferences.platform().id} label={t('translationSettings.defaultTranslator')} onselect={id => translationPreferences.save(id)} />
      </label>
    {/if}
    {#if translationPreferences.error}
      <p class='notice error' role='alert'>{t(translationPreferences.error)}</p>
      {#if !translationPreferences.ready}
        <button type='button' class='secondary' onclick={() => translationPreferences.load()}>{t('android.retry')}</button>
      {/if}
    {/if}
  </div>

  <VersionInfo />
</section>

<style>
  .auth-actions { display: flex; flex-wrap: wrap; column-gap: 16px; }
  .auth-actions button { flex: 1 0 auto; max-width: 100%; font-size: 14px; }
  .appearance { display: grid; gap: 10px; }
  .appearance :global(.theme-options) { width: 100%; }
  .appearance .form-title, label .form-title { font-size: 15px; font-weight: 620; }
  .auth-actions { justify-content: space-between; padding-top: 4px; border-top: 1px solid var(--line); }
  form .field-help { margin-top: -6px; line-height: 1.6; }
  @media (min-width: 640px) {
    section { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); column-gap: 16px; align-items: start; }
    .section-heading, .notice { grid-column: 1 / -1; }
    form, .sync-status { grid-row: span 2; }
    section > :global(.version-info) { grid-column: 2; }
  }
</style>
