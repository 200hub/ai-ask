<script lang='ts'>
  import type { DesktopNoteTodo } from 'ai-ask-shared/todo'
  import type { LocalNote } from './library'
  import type { Workspace } from './workspace.svelte'
  import { ArrowLeft, ChevronRight, Cloud, FileText, ListChecks, NotebookPen } from '@lucide/svelte'
  import { i18n } from 'ai-ask-shared/i18n'
  import { getDesktopNoteTodoDepth, parseDesktopNoteTodos } from 'ai-ask-shared/todo'
  import { errorText } from './cloud'
  import { plainPreview } from './home'

  let { workspace, noteId = $bindable(''), onsync }: { workspace: Workspace, noteId: string, onsync: () => void } = $props()
  const t = i18n.t
  let saving = $state(false)
  let error = $state('')
  // 按创建时间固定卡片次序，连续勾选时卡片不会跳到首行。
  const libraryNotes = $derived(workspace.library.notes)
  const notes = $derived(libraryNotes.filter(note => note.deleted_at === null).sort((a, b) => b.created_at - a.created_at))
  const selected = $derived(notes.find(note => note.id === noteId))

  $effect(() => {
    if (noteId && !selected)
      noteId = ''
  })

  async function toggle(note: LocalNote, index: number) {
    if (saving)
      return
    saving = true
    error = ''
    try {
      await workspace.toggleTask(note, index, workspace.scope)
    }
    catch (cause) {
      error = errorText(cause, 'android.saveFailed')
    }
    finally {
      saving = false
    }
  }
</script>

{#snippet checklist(note: LocalNote, tasks: DesktopNoteTodo[], expanded: boolean)}
  <div class='task-list'>
    {#each expanded ? tasks : tasks.slice(0, 3) as task, index (index)}
      <label class='task' class:done={task.completed} style:--task-depth={Math.min(getDesktopNoteTodoDepth(task), 5)}>
        <input type='checkbox' checked={task.completed} disabled={saving} onchange={(event) => {
          // 原子保存成功后由工作区驱动勾选，失败时保持原样。
          event.currentTarget.checked = task.completed
          void toggle(note, index)
        }} />
        <span>{task.text}
          {#if expanded && (task.priority || task.deadline)}
            <small>{[task.priority && t(`android.notes.priority.${task.priority}`), task.deadline].filter(Boolean).join(' · ')}</small>
          {/if}
        </span>
      </label>
    {:else}
      <p class='field-help'>{t('android.notes.emptyContent')}</p>
    {/each}
    {#if !expanded && tasks.length > 3}
      <button type='button' class='text-button more-tasks' onclick={() => { noteId = note.id }}>
        {i18n.format('android.notes.viewAll', { count: tasks.length })}<ChevronRight size={15} />
      </button>
    {/if}
  </div>
{/snippet}

{#if error}<p class='notice error' role='alert'>{error}</p>{/if}
{#if selected}
  <button type='button' class='text-button back' onclick={() => { noteId = '' }}><ArrowLeft size={17} />{t('android.tabs.notes')}</button>
  <article class='card note-detail' data-color={selected.color}>
    <h1>{selected.title || t(selected.bounds.kind === 'todo' ? 'android.notes.todo' : 'android.notes.untitled')}</h1>
    {#if selected.bounds.kind === 'todo'}
      {@render checklist(selected, parseDesktopNoteTodos(selected.content), true)}
    {:else}
      <div class='markdown-preview'>
        {#await import('ai-ask-shared/markdown')}
          <p role='status'>{t('android.loading')}</p>
        {:then { renderMarkdown }}
          <!-- 共享解析器过滤 HTML 和链接，默认不加载外部图片。 -->
          <!-- eslint-disable-next-line svelte/no-at-html-tags -->
          {@html renderMarkdown(selected.content || t('android.notes.emptyContent'))}
        {:catch}
          <p class='notice error' role='alert'>{t('android.loadFailed')}</p>
        {/await}
      </div>
    {/if}
  </article>
{:else}
  <section aria-labelledby='notes-title'>
    <div class='section-heading'>
      <h1 id='notes-title'>{t('android.tabs.notes')}</h1>
      {#if notes.length}<span class='note-count'>{notes.length}</span>{/if}
    </div>
    <div class='notes-list'>
      {#each notes as note (note.id)}
        {@const todo = note.bounds.kind === 'todo'}
        {@const tasks = todo ? parseDesktopNoteTodos(note.content) : []}
        <article class='card note-card' data-color={note.color}>
          <button type='button' class='note-open' onclick={() => { noteId = note.id }}>
            <span class='note-mark'>{#if todo}<ListChecks size={19} />{:else}<FileText size={18} />{/if}</span>
            <strong>{note.title || t(todo ? 'android.notes.todo' : 'android.notes.untitled')}</strong>
            {#if todo}
              {@const done = tasks.filter(task => task.completed).length}
              <small class:complete={done === tasks.length && done > 0} aria-label={i18n.format('android.notes.progress', { done, total: tasks.length })}>{done}/{tasks.length}</small>
            {/if}
            <ChevronRight size={17} />
            {#if !todo}<span class='note-excerpt'>{plainPreview(note.content) || t('android.notes.emptyContent')}</span>{/if}
          </button>
          {#if todo}
            {@render checklist(note, tasks, false)}
          {/if}
        </article>
      {:else}
        <div class='empty-state'>
          <NotebookPen size={32} strokeWidth={1.6} />
          <strong>{t('android.notes.empty')}</strong>
          <p>{t(workspace.account ? 'android.notes.desktopHint' : 'android.notes.loginHint')}</p>
          {#if !workspace.account}
            <button type='button' class='primary' onclick={onsync}><Cloud size={18} />{t('android.notes.connect')}</button>
          {/if}
        </div>
      {/each}
    </div>
  </section>
{/if}
