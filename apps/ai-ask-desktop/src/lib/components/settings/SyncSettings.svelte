<script lang='ts'>
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { desktopNotesStore } from '$lib/stores/desktop-notes.svelte'
  import { isCloudSyncAvailable, resetPassword } from '$lib/utils/cloud-auth'
  import { HAI_SYNC } from '$lib/utils/constants'
  import { logger } from '$lib/utils/logger'
  import { Cloud, CloudAlert, RefreshCw } from '@lucide/svelte'
  import { passwordResetErrorKey, SupabaseSyncError } from 'ai-ask-shared/supabase-sync'
  import { onMount } from 'svelte'

  const t = i18n.t
  let isBusy = $state(false)
  let authMode = $state<'signin' | 'signup'>('signin')
  let authEmail = $state('')
  let emailInput = $state<HTMLInputElement>()
  let authPassword = $state('')
  let authStatus = $state('')

  const session = $derived(desktopNotesStore.session)
  const lastSyncedAt = $derived(configStore.config.desktopNotesLastSyncedAt)
  const syncAvailable = isCloudSyncAvailable()

  onMount(() => {
    void desktopNotesStore.refreshSession()
  })

  const syncFailed = $derived(configStore.config.desktopNotesSyncEnabled && Boolean(desktopNotesStore.signInRequired || desktopNotesStore.syncError || desktopNotesStore.platformSyncFailed))
  const syncLabel = $derived.by(() => {
    if (desktopNotesStore.signInRequired)
      return t('desktopNotes.sync.signInRequired')
    if (!configStore.config.desktopNotesSyncEnabled)
      return t('android.sync.paused')
    if (!session.authenticated)
      return t('desktopNotes.sync.title')
    if (desktopNotesStore.syncing)
      return t('desktopNotes.sync.syncing')
    if (syncFailed)
      return t('desktopNotes.sync.autoSyncError')
    return desktopNotesStore.hasPendingNotes ? t('desktopNotes.sync.pending') : formatTimestamp(lastSyncedAt)
  })

  function formatTimestamp(timestamp: number | null): string {
    if (!timestamp) {
      return t('desktopNotes.sync.never')
    }

    return new Date(timestamp).toLocaleString()
  }

  async function handleSyncToggle(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    isBusy = true
    try {
      await desktopNotesStore.setSyncEnabled(input.checked)
    }
    catch (error) {
      input.checked = configStore.config.desktopNotesSyncEnabled
      logger.error('Failed to toggle sync', error)
      appState.setError(t('errors.saveFailed'))
    }
    finally {
      isBusy = false
    }
  }

  async function toggleDocuments(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    isBusy = true
    try {
      await desktopNotesStore.setKnowledgeSync(input.checked)
    }
    catch {
      input.checked = configStore.config.knowledgeSyncEnabled
      authStatus = t('errors.saveFailed')
    }
    finally {
      isBusy = false
    }
  }

  async function handleAuth() {
    if (!syncAvailable || isBusy)
      return
    const email = authEmail.trim()
    const password = authPassword
    const register = authMode === 'signup'

    if (!email || !password) {
      authStatus = t('desktopNotes.auth.fillFields')
      return
    }

    if (register && password.length < HAI_SYNC.PASSWORD_MIN_LENGTH) {
      authStatus = i18n.format('desktopNotes.auth.passwordTooShort', {
        min: HAI_SYNC.PASSWORD_MIN_LENGTH,
      })
      return
    }

    isBusy = true
    authStatus = ''

    try {
      if (register) {
        const result = await desktopNotesStore.signUp(email, password)
        if (result.authenticated) {
          authStatus = i18n.format('desktopNotes.auth.signedInAs', { email: result.email ?? email })
        }
        else {
          authStatus = t('desktopNotes.auth.confirmEmail')
          authMode = 'signin'
        }
      }
      else {
        const result = await desktopNotesStore.signIn(email, password)
        authStatus = i18n.format('desktopNotes.auth.signedInAs', { email: result.email ?? email })
      }

      if (desktopNotesStore.session.authenticated)
        authEmail = ''
      authPassword = ''
    }
    catch (error) {
      if (register && error instanceof SupabaseSyncError && error.code === 'user_already_exists') {
        authMode = 'signin'
        authPassword = ''
        authStatus = t('desktopNotes.auth.emailAlreadyRegistered')
        return
      }
      if (error instanceof SupabaseSyncError && error.code === 'confirmation_disabled')
        authStatus = t('desktopNotes.auth.confirmationDisabled')
      else if (error instanceof SupabaseSyncError && error.code === 'email_not_confirmed')
        authStatus = t('android.sync.confirmEmail')
      else
        authStatus = error instanceof Error ? error.message : String(error)
      logger.error('Authentication failed', error)
    }
    finally {
      isBusy = false
    }
  }

  async function handleSignOut() {
    isBusy = true
    try {
      await desktopNotesStore.signOut()
      authStatus = t('desktopNotes.auth.signedOut')
    }
    catch (error) {
      logger.error('Failed to sign out', error)
    }
    finally {
      isBusy = false
    }
  }

  async function handleResetPassword() {
    const email = authEmail.trim()
    if (isBusy || !syncAvailable)
      return
    if (!emailInput?.reportValidity()) {
      authStatus = t('desktopNotes.auth.enterEmail')
      return
    }

    isBusy = true
    authStatus = ''
    try {
      await resetPassword(email)
      authStatus = i18n.format('desktopNotes.auth.resetEmailSent', { email })
    }
    catch (error) {
      authStatus = error instanceof SupabaseSyncError ? t(passwordResetErrorKey(error)) : t('desktopNotes.auth.resetFailed')
      logger.warn('Password reset request failed')
    }
    finally {
      isBusy = false
    }
  }

  async function handleSyncNow() {
    isBusy = true
    try {
      const result = await desktopNotesStore.syncWithCloud()
      authStatus = i18n.format('desktopNotes.sync.successCount', {
        pushed: result.pushed,
        pulled: result.pulled,
      })
    }
    catch (error) {
      authStatus = error instanceof Error ? error.message : String(error)
      logger.error('Failed to sync desktop notes', error)
    }
    finally {
      isBusy = false
    }
  }
</script>

<div class='settings-section standard-settings'>
  <div class='setting-group'>
    <div class='list-header'>
      <h3 class='group-title'>{t('settings.sync')}</h3>
      <span class='sync-link' class:failed={syncFailed} role='status'>
        {#if syncFailed}<CloudAlert size={16} />{:else}<Cloud size={16} />{/if}
        {syncLabel}
      </span>
    </div>
    <div class='setting-item'>
      <div class='setting-label'>
        <span class='label-text'>{t('desktopNotes.sync.enabled')}</span>
        <span class='label-description'>{t('desktopNotes.sync.enabledDescription')}</span>
      </div>
      <label class='toggle-switch'>
        <input
          type='checkbox'
          disabled={!syncAvailable || isBusy}
          aria-label={t('desktopNotes.sync.enabled')}
          checked={configStore.config.desktopNotesSyncEnabled}
          onchange={handleSyncToggle}
        />
        <span class='toggle-slider'></span>
      </label>
    </div>

    <div class='setting-item'>
      <div class='setting-label'>
        <span class='label-text'>{t('knowledge.sync')}</span>
        <span class='label-description'>{t('knowledge.syncHint')}</span>
      </div>
      <label class='toggle-switch'>
        <input type='checkbox' aria-label={t('knowledge.sync')} disabled={isBusy || !syncAvailable}
          checked={configStore.config.knowledgeSyncEnabled} onchange={toggleDocuments} />
        <span class='toggle-slider'></span>
      </label>
    </div>

    <div class='setting-item stacked'>
      <div class='setting-label'>
        <span class='label-text'>{t('desktopNotes.auth.account')}</span>
        <span class='label-description'>{t('desktopNotes.auth.accountDescription')}</span>
      </div>

      {#if session.authenticated}
        <div class='status-box'>
          <div>{i18n.format('desktopNotes.auth.signedInAs', { email: session.email ?? '-' })}</div>
          {#if authStatus}
            <div class='muted'>{authStatus}</div>
          {/if}
        </div>

        <div class='actions-row'>
          <button class='btn-secondary' type='button' onclick={handleSignOut} disabled={isBusy}>
            {t('desktopNotes.auth.signOut')}
          </button>
          <button
            class='btn-primary'
            type='button'
            onclick={handleSyncNow}
            disabled={isBusy || desktopNotesStore.syncing || !configStore.config.desktopNotesSyncEnabled}
          >
            <RefreshCw size={15} />{desktopNotesStore.syncing ? t('desktopNotes.sync.syncing') : t('desktopNotes.sync.now')}
          </button>
        </div>
        {#if desktopNotesStore.platformSyncFailed}
          <div class='auth-status' role='status'>{t('desktopNotes.sync.platformSyncFailed')}</div>
        {/if}
        {#if desktopNotesStore.syncError}
          <div class='auth-status' role='alert'>{t('desktopNotes.sync.autoSyncError')}</div>
        {/if}
      {:else}
        <form class='auth-form' onsubmit={(event) => {
          event.preventDefault()
          void handleAuth()
        }}>
          {#if !syncAvailable}
            <div class='muted'>{t('desktopNotes.auth.serverRequired')}</div>
          {:else if desktopNotesStore.signInRequired}
            <div class='auth-status' role='alert'>{t('desktopNotes.sync.signInRequired')}</div>
          {/if}
          <div class='auth-tabs'>
            <button
              class='auth-tab'
              class:active={authMode === 'signin'}
              type='button'
              onclick={() => {
                authMode = 'signin'
                authStatus = ''
              }}
            >
              {t('desktopNotes.auth.signIn')}
            </button>
            <button
              class='auth-tab'
              class:active={authMode === 'signup'}
              type='button'
              onclick={() => {
                authMode = 'signup'
                authStatus = ''
              }}
            >
              {t('desktopNotes.auth.signUp')}
            </button>
          </div>

          <input
            class='auth-input'
            type='email'
            aria-label={t('desktopNotes.auth.emailPlaceholder')}
            required
            bind:this={emailInput}
            autocomplete='username'
            placeholder={t('desktopNotes.auth.emailPlaceholder')}
            bind:value={authEmail}
            disabled={isBusy}
          />
          <input
            class='auth-input'
            type='password'
            aria-label={t('desktopNotes.auth.passwordPlaceholder')}
            autocomplete={authMode === 'signup' ? 'new-password' : 'current-password'}
            placeholder={t('desktopNotes.auth.passwordPlaceholder')}
            bind:value={authPassword}
            disabled={isBusy}
          />

          {#if authStatus}
            <div class='auth-status' role='status'>{authStatus}</div>
          {/if}

          <div class='actions-row'>
            <button class='btn-primary' type='submit' disabled={isBusy || !syncAvailable}>
              {authMode === 'signup' ? t('desktopNotes.auth.signUp') : t('desktopNotes.auth.signIn')}
            </button>
            {#if authMode === 'signin'}
              <button class='btn-secondary' type='button' onclick={handleResetPassword} disabled={isBusy || !syncAvailable}>
                {t('desktopNotes.auth.forgotPassword')}
              </button>
            {/if}
          </div>
        </form>
      {/if}

      <div class='meta-grid'>
        <div>
          <span class='meta-label'>{t('desktopNotes.sync.lastSyncedAt')}</span>
          <span class='meta-value'>{formatTimestamp(lastSyncedAt)}</span>
        </div>
      </div>
    </div>
  </div>
</div>

<style>
    .sync-link { display:flex; align-items:center; gap:6px; font-size:13px; color:var(--accent-color); }
    .list-header { display:flex; justify-content:space-between; gap:12px; margin-bottom:14px; flex-wrap:wrap; }
    .group-title { margin:0; }
    .failed,.auth-status[role='alert'] { color:var(--error-color); }
    .actions-row {
        display: flex;
        gap: 0.75rem;
        flex-wrap: wrap;
    }

    .btn-primary,
    .btn-secondary { padding:8px 15px; border-radius:var(--radius-field); cursor:pointer; }

    .btn-primary {
        border: none;
        background: var(--accent-color);
        color: var(--text-on-accent);
    }

    .btn-secondary {
        border: 1px solid var(--border-color);
        background: var(--bg-primary);
        color: var(--text-primary);
    }

    .btn-primary:disabled,
    .btn-secondary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
    }

    .status-box,
    .meta-grid {
        padding: 0.875rem;
        background: var(--bg-secondary);
        border: 1px solid var(--border-color);
        border-radius: 0.75rem;
    }

    .status-box {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
        word-break: break-word;
    }

    .auth-form { display: grid; gap: 12px; max-width: 440px; }

    .auth-tabs { display: flex; padding: 4px; gap: 4px; border-radius: 10px; background: var(--bg-secondary); }

    .auth-tab {
        flex: 1;
        padding: 0.5rem 1rem;
        font-size: 0.875rem;
        font-weight: 500;
        background: transparent;
        border: none;
        border-bottom: 2px solid transparent;
        color: var(--text-secondary);
        cursor: pointer;
        transition: all 0.2s ease;
    }

    .auth-tab.active { color: var(--accent-color); background: var(--bg-primary); box-shadow: var(--shadow-sm); border-radius: var(--radius-field); font-weight: 640; }

    .auth-input {
        width: 100%;
        padding: 0.55rem 0.75rem;
        font-size: 0.875rem;
        border: 1px solid var(--border-color);
        border-radius: 0.5rem;
        background: var(--bg-primary);
        color: var(--text-primary);
        box-sizing: border-box;
    }

    .auth-input:focus {
        outline: none;
        border-color: var(--accent-color);
    }

    .auth-input:disabled {
        opacity: 0.5;
    }

    .auth-status {
        user-select: text;
        font-size: 0.8125rem;
        color: var(--text-secondary);
        word-break: break-word;
    }

    .meta-grid {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 0.75rem;
    }

    .meta-label {
        display: block;
        font-size: 0.75rem;
        color: var(--text-secondary);
        margin-bottom: 0.25rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
    }

    .meta-value {
        font-size: 0.875rem;
        color: var(--text-primary);
        word-break: break-word;
    }

</style>
