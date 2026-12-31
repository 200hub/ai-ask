<script lang='ts'>
  import type { DesktopNote, DesktopNoteBounds, DesktopNoteKind } from '$lib/types/desktop-note'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { configStore } from '$lib/stores/config.svelte'
  import { desktopNotesStore } from '$lib/stores/desktop-notes.svelte'
  import { displayOptions } from '$lib/stores/note-display.svelte'
  import {
    DESKTOP_NOTE_COLOR_PRESETS,
  } from '$lib/utils/constants'
  import { logger } from '$lib/utils/logger'
  import { FilePlus2, ListPlus } from '@lucide/svelte'
  import { parseDesktopNoteTodos } from 'ai-ask-shared/todo'
  import { onMount } from 'svelte'
  import TodoFocusSettings from './TodoFocusSettings.svelte'

  const t = i18n.t

  let isBusy = $state(false)
  const activeNotes = $derived(desktopNotesStore.activeNotes.filter(note => note.visible && (!note.sync.ownerId || note.sync.ownerId === desktopNotesStore.quickNotesOwner)))
  let offset = $state(0)
  const page = $derived(Math.min(offset, Math.max(0, Math.ceil(activeNotes.length / 6) - 1)))
  onMount(() => {
    // 主窗口已监听本地提交，这里只在打开时加载本机最新窗口尺寸。
    void desktopNotesStore.init(true).catch(error => logger.warn('Failed to refresh desktop notes', error))
  })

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

  async function unpin(id: string) {
    isBusy = true
    try {
      await desktopNotesStore.closeNoteWindow(id)
      await desktopNotesStore.flushPersistPublic()
    }
    catch {
      appState.setError(t('desktopNotes.saveFailed'))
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
    </div>
    <p class='label-description'>{t('knowledge.pinsHint')}</p>
    <div class='actions-row create-row'>
      <button class='btn-secondary' type='button' onclick={() => appState.currentView = 'knowledge'}>{t('knowledge.title')}</button>
      <button class='btn-primary' type='button' onclick={() => handleCreateNote('markdown')} disabled={isBusy}>
        <FilePlus2 size={16} />{t('knowledge.pinDocument')}
      </button>
      <button class='btn-secondary' type='button' onclick={() => handleCreateNote('todo')} disabled={isBusy}>
        <ListPlus size={17} />{t('knowledge.pinTasks')}
      </button>
    </div>

    {#if activeNotes.length === 0}
      <div class='empty-state'>{t('knowledge.noPins')}</div>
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
              <button class='unpin' type='button' disabled={isBusy} onclick={() => unpin(note.id)}>
                {t('quickNotes.remove')}
              </button>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>

</div>

<style>
    .note-include { display: flex; align-items: center; gap: 5px; margin-right: auto; font-size: 12px; }
    .list-header, .actions-row button {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .list-header { justify-content: space-between; flex-wrap: wrap; margin-bottom: 12px; }
    .list-header .group-title { margin: 0; }
    small { color: var(--text-secondary); font-size: 0.85rem; }
    .create-row { margin-block: 14px; }
    .actions-row {
        display: flex;
        gap: 0.75rem;
        flex-wrap: wrap;
    }

    .btn-primary,
    .btn-secondary,
    .unpin { padding: 8px 15px; font-size: 14px; font-weight: 560; border-radius: var(--radius-field); cursor: pointer; }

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

    .unpin {
        border: none;
        background: transparent;
        color: var(--error-color);
    }

    .btn-primary:disabled,
    .btn-secondary:disabled,
    .unpin:disabled {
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

    .note-subtitle {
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

    .empty-state { padding:14px; color:var(--text-secondary); }
    .note-actions .unpin { margin-inline-start: auto; padding: 6px 10px; }
    .unpin:hover { background: var(--bg-secondary); }
    .note-card:focus-within, .note-card:hover { box-shadow: inset 3px 0 var(--accent-color); }
    .note-card .btn-secondary { padding: 6px 14px; background: var(--accent-soft); color: var(--accent-color); border-color: transparent; }
    .note-card .btn-secondary:hover { background: var(--accent-color); color: var(--text-on-accent); }
</style>
