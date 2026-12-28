<script lang='ts'>
  import type { QuickTabs } from 'ai-ask-shared/quick-note-tabs'
  import type { LocalNote } from './library'
  import type { Workspace } from './workspace.svelte'
  import { capacitor } from '@h-ai/capacitor'
  import QuickNotes from 'ai-ask-shared/quick-notes'
  import { onMount, untrack } from 'svelte'
  import { getData } from './cloud'

  const { workspace, startNew, pin }: {
    workspace: Workspace
    startNew: boolean
    pin: (id: string) => Promise<void>
  } = $props()
  // 当前页面按账号重建，晚到的保存必须使用打开时的归属。
  const owner = untrack(() => workspace.scope)
  const key = `quick-notes-${JSON.stringify(owner)}`
  const notes = $derived(workspace.library.notes.filter(note =>
    note.deleted_at === null && note.bounds.kind !== 'todo',
  ).sort((a, b) => b.updated_at - a.updated_at))
  let editor: { flush: () => Promise<void>, newTab: () => Promise<void>, focusEditor: () => Promise<void> } | undefined

  async function save(previous: LocalNote | undefined, title: string, content: string) {
    const saved = await workspace.saveNoteVersion({
      kind: 'markdown',
      color: previous?.color ?? 'sunny',
      title,
      content,
      visible: false,
    }, owner, previous)
    if (workspace.scope !== owner)
      throw new Error('Quick note changed during save')
    return saved
  }

  async function readTabs(): Promise<unknown> {
    const value = getData(await capacitor.preferences.get(key))
    if (!value)
      return null
    try {
      return JSON.parse(value)
    }
    catch {
      return null
    }
  }

  async function writeTabs(tabs: QuickTabs) {
    getData(await capacitor.preferences.set(key, JSON.stringify(tabs)))
  }

  export async function flush() {
    await editor?.flush()
  }
  export async function newTab() {
    await editor?.newTab()
  }
  export async function focusEditor() {
    await editor?.focusEditor()
  }

  onMount(() => {
    workspace.beforeSessionExpiry = flush
    return () => {
      if (workspace.beforeSessionExpiry === flush)
        workspace.beforeSessionExpiry = undefined
    }
  })
</script>

<QuickNotes bind:this={editor} {notes} {save} {readTabs} {writeTabs} {startNew}
  mobile cloud={Boolean(owner)} syncing={workspace.syncing} syncFailed={workspace.noteSyncFailed}
  unsynced={note => note.dirty} pin={note => pin(note.id)}
  copiedVersion={(original, copy) => original.updated_at === copy.created_at} />
