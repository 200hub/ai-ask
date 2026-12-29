<script lang='ts'>
  import type { DesktopNote, DesktopNoteBounds, DesktopNoteKind } from '$lib/types/desktop-note'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { desktopNotesStore } from '$lib/stores/desktop-notes.svelte'
  import { displayOptions } from '$lib/stores/note-display.svelte'
  import { isCloudSyncAvailable, resetPassword } from '$lib/utils/cloud-auth'
  import {
    DESKTOP_NOTE_COLOR_PRESETS,
    HAI_SYNC,
  } from '$lib/utils/constants'
  import { logger } from '$lib/utils/logger'
  import { Cloud, CloudAlert, FilePlus2, ListPlus, RefreshCw } from '@lucide/svelte'
  import { passwordResetErrorKey, SupabaseSyncError } from 'ai-ask-shared/supabase-sync'
  import { parseDesktopNoteTodos } from 'ai-ask-shared/todo'
  import { onMount } from 'svelte'
  import TodoFocusSettings from './TodoFocusSettings.svelte'

  const t = i18n.t

  let syncSection: HTMLHeadingElement
  let isBusy = $state(false)
  let authMode = $state<'signin' | 'signup'>('signin')
  let authEmail = $state('')
  let emailInput = $state<HTMLInputElement>()
  let authPassword = $state('')
  let authStatus = $state('')

  const activeNotes = $derived(desktopNotesStore.activeNotes.filter(note => !note.sync.ownerId || note.sync.ownerId === desktopNotesStore.quickNotesOwner))
  let offset = $state(0)
  const page = $derived(Math.min(offset, Math.max(0, Math.ceil(activeNotes.length / 6) - 1)))
  const session = $derived(desktopNotesStore.session)
  const lastSyncedAt = $derived(configStore.config.desktopNotesLastSyncedAt)
  const syncAvailable = isCloudSyncAvailable()

  onMount(() => {
    void desktopNotesStore.refreshSession()
    // 主窗口已监听本地提交，这里只在打开时加载本机最新窗口尺寸。
    void desktopNotesStore.init(true).catch(error => logger.warn('Failed to refresh desktop notes', error))
  })

  const syncFailed = $derived(Boolean(desktopNotesStore.signInRequired || desktopNotesStore.syncError || desktopNotesStore.platformSyncFailed))
  const syncLabel = $derived.by(() => {
    if (desktopNotesStore.signInRequired)
      return t('desktopNotes.sync.signInRequired')
    if (!session.authenticated || !configStore.config.desktopNotesSyncEnabled)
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

  function colorPreviewStyle(colorId: string): string {
    const preset = DESKTOP_NOTE_COLOR_PRESETS.find(item => item.id === colorId)
    if (!preset) {
      return ''
    }

    return `background:${preset.background}; border-color:${preset.accent}; color:${preset.text};`
  }

  /** 将逻辑像素 bounds 转换为显示标签 */
  function noteSizeLabel(bounds: DesktopNoteBounds): string {
    return `${Math.round(bounds.width)}×${Math.round(bounds.height)}`
  }

  function notePreview(note: DesktopNote) {
    const tasks = note.kind === 'todo' ? parseDesktopNoteTodos(note.content) : undefined
    const lines = tasks ? tasks.map(item => item.text) : note.content.trim().split('\n', 5)
    const first = lines[0]?.replace(/^#+\s*/, '') ?? ''
    const title = note.title || first.slice(0, 30) || t('desktopNotes.emptyContent')
    const text = lines.slice(title === first ? 1 : 0, 5).join('\n').trim()
    const progress = tasks ? ` · ${tasks.filter(task => task.completed).length}/${tasks.length}` : ''
    return { title, text, progress }
  }

  async function handleFeatureToggle(event: Event) {
    const enabled = (event.target as HTMLInputElement).checked
    isBusy = true

    try {
      await configStore.setDesktopNotesEnabled(enabled)
      if (enabled) {
        await desktopNotesStore.init(true)
        await desktopNotesStore.restoreVisibleWindows()
      }
      else {
        await desktopNotesStore.hideAllWindows()
      }
    }
    catch (error) {
      logger.error('Failed to toggle desktop notes feature', error)
      appState.setError(t('desktopNotes.openError'))
    }
    finally {
      isBusy = false
    }
  }

  async function handleSyncToggle(event: Event) {
    const enabled = (event.target as HTMLInputElement).checked
    try {
      await desktopNotesStore.setSyncEnabled(enabled)
    }
    catch (error) {
      logger.error('Failed to toggle desktop notes sync', error)
      appState.setError(t('desktopNotes.saveFailed'))
    }
  }

  async function handleCreateNote(kind: DesktopNoteKind) {
    isBusy = true
    try {
      const note = await desktopNotesStore.createNote(kind)
      await handleOpenNote(note.id)
    }
    catch (error) {
      logger.error('Failed to create desktop note', error)
      appState.setError(t('desktopNotes.openError'))
    }
    finally {
      isBusy = false
    }
  }

  async function handleOpenNote(noteId: string) {
    const wasBusy = isBusy
    isBusy = true
    try {
      await desktopNotesStore.init(true)
      if (!configStore.config.desktopNotesEnabled) {
        await configStore.setDesktopNotesEnabled(true)
        await desktopNotesStore.restoreVisibleWindows()
      }
      await desktopNotesStore.openNoteWindow(noteId, true)
    }
    catch (error) {
      logger.error('Failed to open desktop note', { noteId, error })
      appState.setError(t('desktopNotes.openError'))
    }
    finally {
      isBusy = wasBusy
    }
  }

  async function handleDeleteNote(noteId: string) {
    try {
      await desktopNotesStore.deleteNote(noteId)
    }
    catch (error) {
      logger.error('Failed to delete desktop note', { noteId, error })
      appState.setError(t('errors.saveFailed'))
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
    <h3 class='group-title'>{t('desktopNotes.title')}</h3>

    <div class='setting-item'>
      <div class='setting-label'>
        <span class='label-text'>{t('desktopNotes.enabled')}</span>
        <span class='label-description'>{t('desktopNotes.enabledDescription')}</span>
      </div>
      <label class='toggle-switch'>
        <input
          type='checkbox'
          aria-label={t('desktopNotes.enabled')}
          checked={configStore.config.desktopNotesEnabled}
          onchange={handleFeatureToggle}
          disabled={isBusy}
        />
        <span class='toggle-slider'></span>
      </label>
    </div>
  </div>

  {#if configStore.config.desktopNotesEnabled}
    <TodoFocusSettings />
  {/if}

  <div class='setting-group'>
    <div class='list-header'>
      <h3 class='group-title'>{t('desktopNotes.listTitle')} <small>{activeNotes.length}</small></h3>
      <button type='button' class='sync-link' class:failed={syncFailed} onclick={() => {
        syncSection.focus({ preventScroll: true })
        syncSection.scrollIntoView({ block: 'start' })
      }}>
        {#if syncFailed}<CloudAlert size={16} />{:else}<Cloud size={16} />{/if}
        {syncLabel}
      </button>
    </div>
    <div class='actions-row create-row'>
      <button class='btn-secondary' type='button' onclick={() => appState.currentView = 'knowledge'}>{t('knowledge.title')}</button>
      <button class='btn-primary' type='button' onclick={() => handleCreateNote('markdown')} disabled={isBusy}>
        <FilePlus2 size={16} />{t('desktopNotes.create')}
      </button>
      <button class='btn-secondary' type='button' onclick={() => handleCreateNote('todo')} disabled={isBusy}>
        <ListPlus size={17} />{t('desktopNotes.todo.create')}
      </button>
    </div>

    {#if activeNotes.length === 0}
      <div class='empty-state'>{t('desktopNotes.empty')}</div>
    {:else}
      <div class='note-list'>
        {#if activeNotes.length > 6}
          <div class='actions-row'>
            <button class='btn-secondary' type='button' disabled={page === 0} onclick={() => offset = page - 1}>{t('knowledge.prev')}</button>
            <span>{page + 1} / {Math.ceil(activeNotes.length / 6)}</span>
            <button class='btn-secondary' type='button' disabled={(page + 1) * 6 >= activeNotes.length} onclick={() => offset = page + 1}>{t('knowledge.next')}</button>
          </div>
        {/if}
        {#each activeNotes.slice(page * 6, page * 6 + 6) as note (note.id)}
          {@const preview = notePreview(note)}
          <div class='note-card'>
            <div class='note-card-header'>
              <div class='note-color' style={colorPreviewStyle(note.color)}>
                {t(`desktopNotes.colors.${note.color}`)}
              </div>
              <div class='note-meta'>
                <div class='note-title'>{preview.title}</div>
                <div class='note-subtitle'>
                  {t(note.kind === 'todo' ? 'desktopNotes.todo.label' : 'desktopNotes.markdownLabel')} · {noteSizeLabel(note.bounds)}{preview.progress}
                </div>
              </div>
            </div>
            {#if preview.text}<div class='note-preview'>{preview.text}</div>{/if}
            <div class='note-actions'>
              {#if note.kind === 'todo' && displayOptions.value.enabled && displayOptions.ready && (note.sync.ownerId ?? null) === desktopNotesStore.displayOwner}
                <label class='note-include'>
                  <input type='checkbox' checked={!displayOptions.value.excluded.includes(note.id)}
                    onchange={event => displayOptions.update({
                      excluded: event.currentTarget.checked
                        ? displayOptions.value.excluded.filter(id => id !== note.id)
                        : [...displayOptions.value.excluded, note.id],
                    })} />
                  {t('desktopNotes.focus.include')}
                </label>
              {/if}
              <button class='btn-secondary' type='button' disabled={isBusy} onclick={() => handleOpenNote(note.id)}>
                {t('desktopNotes.open')}
              </button>
              <button class='btn-danger' type='button' disabled={isBusy} onclick={() => handleDeleteNote(note.id)}>
                {t('desktopNotes.delete')}
              </button>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>

  <div class='setting-group'>
    <h3 class='group-title' bind:this={syncSection} tabindex='-1'>{t('desktopNotes.sync.title')}</h3>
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
    .note-include { display: flex; align-items: center; gap: 5px; margin-right: auto; font-size: 12px; }
    .group-title:focus { outline: none; color: var(--accent-color); scroll-margin-top: 12px; }
    .list-header, .sync-link, .actions-row button {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .list-header { justify-content: space-between; flex-wrap: wrap; margin-bottom: 12px; }
    .list-header .group-title { margin: 0; }
    small { color: var(--text-secondary); font-size: 0.85rem; }
    .sync-link { background: none; color: var(--accent-color); cursor: pointer; border: 0; padding-block: 6px; }
    .sync-link:hover { text-decoration: underline; }
    .failed, .auth-status[role='alert'] { color: var(--error-color); }
    .create-row { margin-bottom: 14px; }
    .actions-row {
        display: flex;
        gap: 0.75rem;
        flex-wrap: wrap;
    }

    .btn-primary,
    .btn-secondary,
    .btn-danger { padding: 8px 15px; font-size: 14px; font-weight: 560; border-radius: var(--radius-field); cursor: pointer; }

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

    .btn-danger {
        border: none;
        background: transparent;
        color: var(--error-color);
    }

    .btn-primary:disabled,
    .btn-secondary:disabled,
    .btn-danger:disabled {
        opacity: 0.5;
        cursor: not-allowed;
    }

    .note-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 12px; }

    .note-card { min-width: 0; background: var(--bg-primary); padding: 16px; display: flex; flex-direction: column; gap: 12px; }

    .note-card-header {
        display: flex;
        gap: 0.75rem;
        align-items: center;
    }

    .note-color { flex-shrink: 0; border-radius: 7px; padding: 5px 7px; font-size: 12px; font-weight: 600; }

    .note-meta {
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
        min-width: 0;
    }

    .note-title {
        font-size: 0.95rem;
        font-weight: 600;
        color: var(--text-primary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .note-subtitle,
    .muted {
        font-size: 0.8rem;
        color: var(--text-secondary);
    }

    .note-preview {
        flex: 1;
        min-height: 1.5em;
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--text-secondary);
        display: -webkit-box;
        line-clamp: 4;
        -webkit-line-clamp: 4;
        -webkit-box-orient: vertical;
        overflow: hidden;
        white-space: pre-wrap;
        word-break: break-word;
    }

    .note-actions { margin-top: auto; padding-top: 10px; border-top: 1px solid var(--border-color); display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }

    .empty-state,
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

    .note-actions .btn-danger { margin-inline-start: auto; padding: 6px 10px; }
    .btn-danger:hover { background: var(--error-tint); }
    .note-card:focus-within, .note-card:hover { box-shadow: inset 3px 0 var(--accent-color); }
    .note-card .btn-secondary { padding: 6px 14px; background: var(--accent-soft); color: var(--accent-color); border-color: transparent; }
    .note-card .btn-secondary:hover { background: var(--accent-color); color: var(--text-on-accent); }
    .sync-link { gap: 6px; }
</style>
