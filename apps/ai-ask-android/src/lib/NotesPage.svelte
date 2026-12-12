<script lang='ts'>
  import type { LocalNote, NoteKind } from './library'
  import type { Workspace } from './workspace.svelte'
  import { FileText, ListChecks, NotebookPen, Plus } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { parseDesktopNoteTodos } from 'ai-ask-shared/todo'
  import NoteEditor from './NoteEditor.svelte'

  let { workspace, editing = $bindable(false) }: { workspace: Workspace, editing?: boolean } = $props()
  const t = i18n.t
  const filters = ['all', 'markdown', 'todo'] as const
  let filter = $state<(typeof filters)[number]>('all')
  let draft = $state.raw<{ kind: NoteKind, note?: LocalNote, scope: string | null }>()
  let editor = $state<NoteEditor>()
  const notes = $derived(workspace.library.notes.filter(note => note.deleted_at === null
    && (filter === 'all' || filter === (note.bounds.kind ?? 'markdown'))).sort((left, right) => right.updated_at - left.updated_at))

  function edit(kind: NoteKind, note?: LocalNote) {
    draft = { kind, note, scope: workspace.scope }
    editing = true
  }

  function close(saved = false) {
    if (saved && draft && filter !== 'all' && filter !== draft.kind)
      filter = draft.kind
    draft = undefined
    editing = false
  }

  export function back(): boolean {
    if (!draft)
      return false
    editor?.back()
    return true
  }

  function date(timestamp: number) {
    return new Intl.DateTimeFormat(i18n.locale.get(), { month: 'short', day: 'numeric' }).format(timestamp)
  }
</script>

{#if draft}
  <NoteEditor {workspace} {...draft} onclose={close} bind:this={editor} />
{:else}
  <section aria-labelledby='notes-title'>
    <div class='section-heading'>
      <h1 id='notes-title'>{t('android.tabs.notes')}</h1>
    </div>
    <div class='create-note-actions'>
      <button type='button' class='primary' onclick={() => edit('markdown')}><Plus size={18} />{t('android.notes.newMarkdown')}</button>
      <button type='button' class='secondary' onclick={() => edit('todo')}><ListChecks size={19} />{t('android.notes.newTodo')}</button>
    </div>
    <div class='filters' aria-label={t('android.notes.filter')}>
      {#each filters as item (item)}
        <button type='button' class:active={filter === item} aria-pressed={filter === item} onclick={() => { filter = item }}>{t(`android.notes.${item}`)}</button>
      {/each}
    </div>
    <div class='notes-list'>
      {#each notes as note (note.id)}
        {@const kind = note.bounds.kind ?? 'markdown'}
        {@const tasks = kind === 'todo' ? parseDesktopNoteTodos(note.content) : []}
        <button type='button' class='note-card' data-color={note.color} onclick={() => edit(kind, note)}>
          <span class='note-mark'>{#if kind === 'todo'}<ListChecks size={20} />{:else}<FileText size={20} />{/if}</span>
          <span class='note-summary'>
            <strong>{note.title || tasks[0]?.text || t('android.notes.untitled')}</strong>
            <small>{kind === 'todo' ? i18n.format('android.notes.progress', { done: tasks.filter(item => item.completed).length, total: tasks.length }) : note.content.trim() || t('android.notes.emptyContent')}</small>
          </span>
          <small class='note-date'>{date(note.updated_at)}</small>
        </button>
      {:else}
        <div class='empty-state'><NotebookPen size={30} strokeWidth={1.6} /><strong>{t('android.notes.empty')}</strong></div>
      {/each}
    </div>
  </section>
{/if}
