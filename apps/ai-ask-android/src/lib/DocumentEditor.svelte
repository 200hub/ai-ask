<script lang='ts'>
  import type { LocalNote } from './library'
  import type { Workspace } from './workspace.svelte'
  import { AiDocumentEditor } from '@h-ai/ui/components/scenes/ai/index'
  import { ArrowLeft, Check, CodeXml, Ellipsis, LayoutGrid } from '@lucide/svelte'
  import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
  import { i18n } from 'ai-ask-shared/i18n'
  import { preserveSelection, titlePrefix, watchReadOnly, withTitlePrefix } from 'ai-ask-shared/note-editor'
  import { quickTitle } from 'ai-ask-shared/quick-note-tabs'
  import { onMount, tick, untrack } from 'svelte'

  const { workspace, note, saved, leave, pin, more }: {
    workspace: Workspace
    note?: LocalNote
    saved: (id: string) => void
    leave: () => Promise<boolean>
    pin: () => Promise<void>
    more: () => void
  } = $props()
  const t = i18n.t
  const owner = untrack(() => workspace.scope)
  let original = $state.raw(untrack(() => note))
  let title = $state(untrack(() => note?.title ?? ''))
  let content = $state(untrack(() => note?.content ?? ''))
  let prefix = $state(untrack(() => titlePrefix(content, title)))
  let article = $state<HTMLElement | null>(null)
  let source = $state(false)
  let required = $state(false)
  let dirty = $state(false)
  let busy = $state(false)
  let invalid = $state(false)
  let composing = $state(false)
  let failed = $state(false)
  let conflict = $state(false)
  let timer: ReturnType<typeof setTimeout>
  let pending = Promise.resolve()
  const status = $derived.by(() => {
    if (dirty || busy)
      return 'quickNotes.saving'
    if (!owner)
      return 'quickNotes.local'
    if (!workspace.syncEnabled)
      return 'android.sync.paused'
    if (workspace.noteSyncFailed)
      return 'quickNotes.syncFailed'
    return note?.dirty ? 'desktopNotes.sync.pending' : 'desktopNotes.sync.autoSyncSuccess'
  })

  function touch() {
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(persist, 360)
  }

  function editBody(body: string) {
    const next = withTitlePrefix(prefix, body)
    if (next !== content) {
      prefix = next.slice(0, next.length - body.length)
      content = next
      touch()
    }
  }

  function checkInput() {
    invalid = article?.getAttribute('aria-invalid') === 'true'
  }

  // 返回、切页、系统暂停与同步失效都等同一条保存队列。保存中继续输入的部分下一轮再写。
  export function flush() {
    clearTimeout(timer)
    const job = pending.then(async () => {
      checkInput()
      if (composing || invalid)
        throw new Error('Document is still being edited')
      busy = true
      try {
        while (dirty) {
          const text = content
          const name = title
          if (!original && !name.trim() && !text.trim()) {
            dirty = false
            break
          }
          const previous = original
          const next = await workspace.saveNoteVersion({
            kind: 'markdown',
            visible: false,
            title: name.trim() || quickTitle(text),
            content: text,
            color: previous?.color ?? 'sunny',
          }, owner, previous)
          if (owner !== workspace.scope)
            throw new Error('Document owner changed')
          if (previous && previous.id !== next.id)
            conflict = true
          original = next
          saved(next.id)
          dirty = name !== title || text !== content
          if (composing || invalid)
            throw new Error('Document is still being edited')
        }
        failed = false
      }
      catch (error) {
        failed = true
        throw error
      }
      finally {
        busy = false
      }
    })
    pending = job.catch(() => {})
    return job
  }

  function persist() {
    if (!composing)
      void flush().catch(() => {})
  }

  async function afterSave(action: () => void) {
    try {
      await flush()
      await tick()
      action()
    }
    catch {
      failed = true
    }
  }

  $effect(() => {
    if (!note || dirty || busy || invalid || composing || original?.id !== note.id || original === note)
      return
    if (note.title !== original.title || note.content !== original.content) {
      title = note.title
      content = note.content
      prefix = titlePrefix(content, title)
    }
    original = note
  })

  $effect(() => {
    const host = article
    if (!host || source)
      return
    if (!original)
      host.focus({ preventScroll: true })
    return watchReadOnly(host, () => {
      if (!invalid && !composing && article === host)
        source = required = true
    })
  })

  onMount(() => {
    workspace.beforeSessionExpiry = flush
    return () => {
      clearTimeout(timer)
      if (workspace.beforeSessionExpiry === flush)
        workspace.beforeSessionExpiry = undefined
    }
  })
</script>

<section class='writing' oncompositionstart={() => composing = true} oncompositionend={() => {
  composing = false
  checkInput()
  if (dirty)
    persist()
}}>
  <header>
    <button class='plain-icon' aria-label={t('knowledge.title')} onclick={() => leave()}><ArrowLeft size={21} /></button>
    <small>{t(status)}</small>
    <button class='plain-icon' aria-label={t('knowledge.source')} aria-pressed={source} disabled={invalid || composing}
      onclick={() => {
        if (source)
          prefix = titlePrefix(content, title)
        required = false
        source = !source
      }}><CodeXml size={20} /></button>
    <button class='plain-icon' disabled={!note && !dirty} aria-label={t('android.notes.pin')} onclick={() => afterSave(pin)}><LayoutGrid size={19} /></button>
    <button class='plain-icon' disabled={!note && !dirty} aria-label={t('android.notes.more')} onclick={() => afterSave(more)}><Ellipsis size={22} /></button>
    <button class='plain-icon done' aria-label={t('knowledge.done')} onclick={() => leave()}><Check size={21} /></button>
  </header>
  {#if failed || invalid}
    <p role='alert'>{t(invalid ? 'quickNotes.invalid' : 'quickNotes.saveFailed')} <button class='text-button' onclick={persist}>{t('common.retry')}</button></p>
  {:else if conflict || required}
    <p role='status'>{t(conflict ? 'quickNotes.conflict' : 'knowledge.sourceHint')}</p>
  {/if}
  <input aria-label={t('desktopNotes.titlePlaceholder')} placeholder={t('desktopNotes.untitled')} maxlength={NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH}
    value={title} oninput={(event) => {
      title = event.currentTarget.value
      if (!invalid)
        prefix = titlePrefix(content, title)
      touch()
    }} />
  <div class='body' use:preserveSelection>
    {#if source}
      <textarea value={content} spellcheck='false' aria-label={t('knowledge.source')} oninput={(event) => {
        content = event.currentTarget.value
        touch()
      }}></textarea>
    {:else}
      <AiDocumentEditor class='document mobile-doc' size='sm' editable bind:previewHost={article} bind:content={() => content.slice(prefix.length), editBody}
        sourceKind='markdown' toolbarActions={[]} showOutline={false} minimap={false} fontSize={16}
        remoteImages={false} allowHtmlTags={false} allowUnsafeCodePreview={false} enableHighlight={false}
        showRunButton={false} onpreviewinput={checkInput} onpreviewblur={persist} />
    {/if}
  </div>
</section>

<style>
  .writing { display:flex; flex-direction:column; height:100%; background:var(--surface); }
  header { display:flex; align-items:center; padding:3px 8px; gap:2px; border-bottom:1px solid var(--line); }
  small { flex:1; font-size:12px; color:var(--muted); overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  .done,button[aria-pressed=true] { color:var(--accent); background:var(--accent-soft); border-radius:12px; }
  input,textarea { width:100%; border:0; background:transparent; padding:14px 18px; color:var(--ink); outline:none; font-size:21px; font-weight:650; }
  textarea { resize:none; height:100%; font:16px/1.65 monospace; }
  .body { flex:1; min-height:0; }
  .body :global(.mobile-doc) { height:100%; background:var(--surface); border:none; border-radius:0; box-shadow:none; }
  .body :global(.mobile-doc article) { min-height:100%; padding:12px 18px 44px; }
  .body :global(.mobile-doc .edit-bar) { padding:3px 8px; gap:3px; flex-wrap:nowrap; overflow-x:auto; justify-content:flex-start; scrollbar-width:none; }
  .body :global(.mobile-doc .edit-bar > *) { flex-shrink:0; }
  .body :global(.mobile-doc .edit-bar .tools) { flex:none; flex-wrap:nowrap; justify-content:flex-start; order:0; }
  .body :global(.mobile-doc .edit-bar fieldset) { margin:0; padding:0; border:0; min-width:max-content; }
  .body :global(.mobile-doc .edit-bar button) { min-width:36px; min-height:40px; }
  .body :global(.mobile-doc .edit-bar select) { flex:0 0 86px; min-width:86px; max-width:86px; }
  p { padding:8px 16px; color:var(--muted); font-size:13px; }
  p[role=alert] { color:var(--error); }
</style>
