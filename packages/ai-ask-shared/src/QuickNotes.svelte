<script lang='ts' generics="Note extends QuickNote">
  import type { Snippet } from 'svelte'
  import type { QuickNote, QuickTabs } from './quick-note-tabs'
  import { AiDocumentEditor } from '@h-ai/ui/components/scenes/ai/index'
  import { Bold, Check, FileText, Heading2, Italic, LayoutGrid, List, NotebookPen, Plus, Search, X } from '@lucide/svelte'
  import { onMount, tick } from 'svelte'
  import { i18n } from './i18n.svelte'
  import { quickTitle, restoreTabs } from './quick-note-tabs'

  interface Props {
    notes: Note[]
    readTabs: () => Promise<unknown>
    writeTabs: (tabs: QuickTabs) => Promise<void>
    save: (previous: Note | undefined, title: string, content: string) => Promise<Note>
    pin: (note: Note) => Promise<void>
    added?: (note: Note) => boolean
    controls?: Snippet
    startNew?: boolean
    dismiss?: () => void
    cloud?: boolean
    mobile?: boolean
  }
  const { notes, readTabs, writeTabs, save, pin, added, controls, startNew, dismiss, cloud, mobile }: Props = $props()
  const t = i18n.t
  let ids = $state<string[]>([])
  let offsets: Record<string, number> = {}
  let opened = $state.raw<Note>()
  let content = $state('')
  let dirty = $state(false)
  let busy = $state(false)
  let saving = $state(false)
  let failed = $state(false)
  let pinFailed = $state(false)
  let ready = $state(false)
  let editorKey = $state(0)
  let preview = $state<HTMLElement | null>(null)
  let strip = $state<HTMLDivElement>()
  let search: HTMLDialogElement
  let field: HTMLInputElement
  let query = $state('')
  let selection = $state<{ x: number, y: number }>()
  const formats = [
    { command: 'bold', icon: Bold, label: 'quickNotes.bold' },
    { command: 'italic', icon: Italic, label: 'quickNotes.italic' },
    { command: 'formatBlock', icon: Heading2, label: 'quickNotes.heading' },
    { command: 'insertUnorderedList', icon: List, label: 'quickNotes.list' },
  ] as const
  let timer: ReturnType<typeof setTimeout> | undefined
  let focusTimer: ReturnType<typeof setTimeout> | undefined
  let remembered = ''
  let pending = Promise.resolve()
  let disposed = false
  const current = $derived(notes.find(note => note.id === opened?.id))
  const onDesktop = $derived(current && added?.(current))
  const results = $derived.by(() => {
    const needle = query.trim().toLocaleLowerCase()
    return needle ? notes.filter(note => note.title.toLocaleLowerCase().includes(needle) || note.content.toLocaleLowerCase().includes(needle)) : notes
  })

  // 仅在 Hai 正文有可编辑选区时显示常用格式，普通输入不占工具栏高度。
  function updateSelection() {
    const value = window.getSelection()
    if (!value?.rangeCount || value.isCollapsed || !preview || !preview.contains(value.anchorNode) || !preview.contains(value.focusNode)) {
      selection = undefined
      return
    }
    const range = value.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    const box = preview.getBoundingClientRect()
    if (rect.bottom < box.top || rect.top > box.bottom) {
      selection = undefined
      return
    }
    selection = {
      x: Math.min(Math.max(104, rect.left + rect.width / 2), innerWidth - 104),
      y: rect.top > 148 ? rect.top - 56 : Math.min(innerHeight - 60, rect.bottom + 6),
    }
  }

  function applyFormat(command: typeof formats[number]['command']) {
    const value = window.getSelection()
    if (!preview || !value?.rangeCount || !preview.contains(value.getRangeAt(0).commonAncestorContainer))
      return
    const node = value.anchorNode
    const parent = node instanceof Element ? node : node?.parentElement
    if (parent?.closest('pre,code,table,[contenteditable=false]'))
      return
    // 沿用 WebView 编辑命令触发标准 input，撤销和 Markdown 序列化交给 Hai 编辑器。
    document.execCommand(command, false, command === 'formatBlock' ? parent?.closest('h2') ? 'p' : 'h2' : undefined)
    updateSelection()
  }

  function rememberCaret() {
    const selection = window.getSelection()
    if (!preview || !opened || !selection?.focusNode || !preview.contains(selection.focusNode))
      return
    const range = document.createRange()
    range.selectNodeContents(preview)
    range.setEnd(selection.focusNode, selection.focusOffset)
    offsets[opened.id] = range.toString().length
  }

  /** 使用 Hai 公开的正文容器还原文本选区，位置超过新版正文时落到末尾。 */
  export async function focusEditor() {
    const key = editorKey
    clearTimeout(focusTimer)
    await tick()
    if (disposed || key !== editorKey || search?.open)
      return
    restoreCaret()
    revealTab()
    // 冷启动时 Android WebView 可能晚于正文就绪。仅在焦点仍为空时补一次，避免抢走搜索框和按钮焦点。
    if (mobile) {
      focusTimer = setTimeout(() => {
        if (!disposed && key === editorKey && !document.hidden && document.activeElement === document.body && !document.querySelector('dialog[open]'))
          restoreCaret()
      }, 250)
    }
  }

  function restoreCaret() {
    if (!preview?.isContentEditable || !preview.isConnected)
      return
    preview.focus()
    let remaining = opened ? offsets[opened.id] ?? preview.textContent?.length ?? 0 : 0
    const nodes = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    range.selectNodeContents(preview)
    range.collapse(false)
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      const length = node.textContent?.length ?? 0
      if (remaining <= length) {
        range.setStart(node, remaining)
        range.collapse(true)
        break
      }
      remaining -= length
    }
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  function revealTab() {
    strip?.querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function open(note?: Note) {
    if (note && !ids.includes(note.id))
      ids.push(note.id)
    selection = undefined
    opened = note
    content = note?.content ?? ''
    pinFailed = false
    editorKey++
    void focusEditor()
  }

  function change(value: string) {
    if (value === content)
      return
    content = value
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(persist, 240)
  }

  async function remember() {
    if (!ready || disposed)
      return
    rememberCaret()
    const tabs = restoreTabs(notes, { ids, active: opened?.id, offsets })
    const snapshot = JSON.stringify(tabs)
    if (snapshot === remembered)
      return
    await writeTabs(tabs)
    remembered = snapshot
  }

  function submitSearch(event: SubmitEvent) {
    event.preventDefault()
    if (results[0])
      selectResult(results[0].id)
  }

  // 只有上一笔落盘后才取下一份正文，避免快速输入时旧回执覆盖新内容。
  export function flush() {
    clearTimeout(timer)
    const write = pending.then(async () => {
      saving = true
      try {
        do {
          if (dirty) {
            const text = content
            if (opened || text.trim()) {
              const saved = await save(opened, quickTitle(text, opened), text)
              const resizeTab = saved.title !== opened?.title || saved.id !== opened?.id
              opened = saved
              if (!ids.includes(saved.id))
                ids.push(saved.id)
              if (resizeTab) {
                await tick()
                revealTab()
              }
            }
            dirty = content !== text
          }
          await remember()
        } while (dirty)
        failed = false
      }
      catch (error) {
        failed = true
        throw error
      }
      finally {
        saving = false
      }
    })
    pending = write.catch(() => {})
    return write
  }

  function persist() {
    void flush().catch(() => {})
  }

  async function switchTab(id?: string, close?: string) {
    if (busy || !ready)
      return
    busy = true
    try {
      await flush()
      if (close) {
        const position = ids.indexOf(close)
        ids = ids.filter(item => item !== close)
        if (opened?.id !== close) {
          await remember()
          return
        }
        id = ids[Math.min(position, ids.length - 1)]
      }
      open(notes.find(note => note.id === id))
      await remember()
    }
    catch {
      failed = true
    }
    finally {
      busy = false
    }
  }

  export function newTab() {
    return switchTab()
  }

  async function addToDesktop() {
    if (busy)
      return
    busy = true
    pinFailed = false
    try {
      await flush()
      if (opened)
        await pin(opened)
    }
    catch {
      pinFailed = true
    }
    finally {
      busy = false
    }
  }

  function tabKeys(event: KeyboardEvent, id: string) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
      return
    event.preventDefault()
    const next = event.key === 'Home'
? 0
: event.key === 'End'
? ids.length - 1
      : (ids.indexOf(id) + (event.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length
    void switchTab(ids[next]).then(() => strip?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
  }

  function find() {
    rememberCaret()
    query = ''
    search.showModal()
    field.focus()
  }

  function selectResult(id: string) {
    search.close()
    void switchTab(id)
  }

  function shortcut(event: KeyboardEvent) {
    if (event.isComposing || !ready || search.open)
      return
    const key = event.key.toLowerCase()
    if (event.key === 'Escape' && dismiss && !document.querySelector('dialog[open]')) {
      event.preventDefault()
      dismiss()
      return
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey || !['n', 'k', 's', 'w'].includes(key))
      return
    event.preventDefault()
    event.stopPropagation()
    if (key === 'n')
      void newTab()
    if (key === 'k')
      find()
    if (key === 's')
      persist()
    if (key === 'w' && opened)
      void switchTab(undefined, opened.id)
  }

  async function initialize() {
    try {
      const saved = await readTabs()
      if (disposed)
        return
      const tabs = restoreTabs(notes, saved)
      ids = tabs.ids
      offsets = tabs.offsets
      ready = true
      failed = false
      open(startNew ? undefined : notes.find(note => note.id === tabs.active))
    }
    catch {
      failed = true
    }
  }

  $effect(() => {
    if (!ready || !opened || dirty || saving || busy)
      return
    if (!current) {
      ids = ids.filter(id => notes.some(note => note.id === id))
      open(notes.find(note => note.id === ids.at(-1)))
    }
    else if (content !== current.content || opened.title !== current.title) {
      opened = current
      content = current.content
    }
  })

  onMount(() => {
    void initialize()
    window.addEventListener('keydown', shortcut, true)
    const onHidden = () => {
      if (document.hidden && ready)
        persist()
    }
    document.addEventListener('selectionchange', updateSelection)
    document.addEventListener('scroll', updateSelection, true)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      disposed = true
      clearTimeout(timer)
      clearTimeout(focusTimer)
      document.removeEventListener('selectionchange', updateSelection)
      document.removeEventListener('scroll', updateSelection, true)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('keydown', shortcut, true)
    }
  })
</script>

<section class='quick' class:mobile aria-label={t('quickNotes.title')}>
  <div class='quick-bar'>
    <div class='brand' data-tauri-drag-region>
      <NotebookPen size={18} />{t('quickNotes.title')}
    </div>
    <button type='button' aria-label={t('quickNotes.search')} title={t('quickNotes.search')} onclick={find} disabled={!ready}><Search size={18} /></button>
    <button type='button' class:active={onDesktop} aria-label={mobile ? t('android.notes.pin') : onDesktop ? t('quickNotes.remove') : t('quickNotes.add')}
      title={mobile ? t('android.notes.pin') : onDesktop ? t('quickNotes.remove') : t('quickNotes.add')}
      onclick={addToDesktop} disabled={!ready || busy || (!opened && !content.trim())}><LayoutGrid size={18} /></button>
    {@render controls?.()}
  </div>
  {#if ready}
    <div class='tab-bar'>
      <div class='strip' bind:this={strip} role='tablist' aria-label={t('quickNotes.title')}>
        {#each ids as id (id)}
          {@const note = notes.find(item => item.id === id)}
          {#if note}
            {@const label = note.title || quickTitle(note.content) || t('desktopNotes.untitled')}
            <div class='tab' class:selected={opened?.id === id}>
              <button type='button' role='tab' aria-selected={opened?.id === id} title={label} tabindex={opened?.id === id ? 0 : -1} onkeydown={event => tabKeys(event, id)} onclick={() => switchTab(id)}><span>{label}</span></button>
              <button type='button' class='close-tab' aria-label={i18n.format('quickNotes.closeTab', { title: label })} title={t('common.close')} onclick={() => switchTab(undefined, id)}><X size={14} /></button>
            </div>
          {/if}
        {/each}
        {#if !opened}
          <div class='tab selected'><button role='tab' aria-selected='true' type='button' onclick={focusEditor}>{t('quickNotes.new')}</button></div>
        {/if}
      </div>
      <button type='button' class='plus' aria-label={t('quickNotes.new')} title={t('quickNotes.new')} disabled={busy} onclick={newTab}><Plus size={19} /></button>
    </div>
    <div class='quick-editor'>
      {#if !content && !opened}
        <span class='placeholder'>{t('quickNotes.placeholder')}</span>
      {/if}
      {#if selection}
        <div class='format' role='group' aria-label={t('quickNotes.format')} style:left={`${selection.x}px`} style:top={`${selection.y}px`}>
          {#each formats as action (action.command)}
            <button type='button' title={t(action.label)} aria-label={t(action.label)} onpointerdown={event => event.preventDefault()} onclick={() => applyFormat(action.command)}><action.icon size={17} /></button>
          {/each}
        </div>
      {/if}
      {#key editorKey}
        <AiDocumentEditor class='quick-document' editable bind:content={() => content, change} bind:previewHost={preview}
          sourceKind='markdown' showOutline={false} showToolbar={false}
          remoteImages={false} allowHtmlTags={false} allowUnsafeCodePreview={false}
          showRunButton={false} enableHighlight={false} fontSize={16} onpreviewblur={persist} />
      {/key}
    </div>
  {:else if !failed}
    <p role='status'>{t('common.loading')}</p>
  {/if}
  {#if failed || pinFailed}
    <div class='failure' role='alert'>
      {failed ? t('desktopNotes.saveFailed') : mobile ? t('android.notes.widgetError') : t('desktopNotes.openError')}
      <button type='button' onclick={() => !ready ? initialize() : failed ? persist() : addToDesktop()}>{t('common.retry')}</button>
    </div>
  {:else if ready}
    <div class='foot'>
      {#if !dirty && !saving}<Check size={14} />{/if}
      <span>{dirty || saving ? t('quickNotes.saving') : cloud ? t('quickNotes.sync') : t('quickNotes.local')}</span>
      {#if !mobile}<kbd title={t('quickNotes.search')}>Ctrl K</kbd><kbd title={t('quickNotes.new')}>Ctrl N</kbd>{/if}
    </div>
  {/if}
  <dialog bind:this={search} aria-label={t('quickNotes.search')}>
    <form onsubmit={submitSearch}>
      <Search size={17} />
      <input type='search' bind:this={field} bind:value={query} placeholder={t('quickNotes.search')} aria-label={t('quickNotes.search')} />
      <button type='button' aria-label={t('common.close')} onclick={() => search.close()}><X size={17} /></button>
    </form>
    <div class='results'>
      {#each results as note (note.id)}
        <button type='button' onclick={() => selectResult(note.id)}>
          <FileText size={16} /><span>{note.title || quickTitle(note.content) || t('desktopNotes.untitled')}</span>
        </button>
      {:else}
        <p>{t('quickNotes.noResults')}</p>
      {/each}
    </div>
  </dialog>
</section>

<style>
  .quick {
    --paper: var(--color-base-100);
    --soft: var(--color-base-200);
    --edge: var(--color-base-300);
    --fg: var(--color-base-content);
    --subtle: var(--ink-muted);
    --primary: var(--color-primary);
    display: flex; flex-direction: column; min-height: 0; height: 100%;
    background: var(--paper); color: var(--fg); font-size: 14px;
  }
  .quick-bar, .brand, .tab-bar, .tab, .strip, .foot, .failure, form, button {
    display: flex; align-items: center;
  }
  .quick-bar { padding: 5px 8px 4px 16px; background: var(--paper); gap: 3px; }
  .quick-bar > button:first-of-type { margin-left: auto; }
  .brand { gap: 8px; flex: 1; min-width: 0; font-size: 14px; font-weight: 650; height: 34px; user-select: none; }
  .brand :global(svg) { color: var(--primary); pointer-events: none; }
  button, .quick-bar :global(.window-control) {
    color: var(--subtle); background: transparent; border: 0; justify-content: center;
    border-radius: 7px; cursor: pointer; height: 34px; min-width: 34px; padding: 0 7px;
    font: inherit; display: inline-flex; align-items: center; flex-shrink: 0;
  }
  button:hover, .quick-bar :global(.window-control:hover) { background: var(--edge); }
  button:disabled { opacity: .45; cursor: default; }
  button.active, .quick-bar :global(.window-control[aria-pressed=true]), .plus { color: var(--primary); background: var(--surface-tint); }
  .tab-bar { min-height: 43px; padding: 0 10px; gap: 6px; background: var(--paper); border-bottom: 1px solid var(--edge); }
  .strip { overscroll-behavior-inline: contain; }
  .plus { min-width: 28px; height: 28px; padding: 0; }
  .strip { flex: 0 1 auto; min-width: 0; gap: 3px; overflow-x: auto; scrollbar-width: none; height: 100%; }
  .tab { flex: none; max-width: min(176px, 70%); align-self: stretch; padding: 0 4px; border-bottom: 2px solid transparent; }
  .tab.selected { border-color: var(--primary); }
  .tab.selected [role=tab] { color: var(--primary); font-weight: 600; }
  .tab [role=tab] { min-width: 0; flex-shrink: 1; font-size: 13px; white-space: nowrap; }
  .close-tab { min-width: 24px; height: 24px; padding: 0; }
  button span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .quick-editor { position: relative; flex: 1; min-height: 0; overflow: auto; user-select: text; }
  /* 编辑器占满窗口，工具区与正文只用分隔线区分。 */
  .quick-editor :global(.quick-document) { border: 0; border-radius: 0; box-shadow: none; background: var(--paper); }
  .placeholder { position: absolute; pointer-events: none; top: 28px; left: 25px; color: var(--ink-quiet); font-size: 15px; z-index: 1; }
  .format { display: flex; position: fixed; transform: translateX(-50%); gap: 2px; z-index: var(--hai-z-dropdown); padding: 4px;
    background: var(--paper); border: 1px solid var(--edge); box-shadow: var(--shadow-panel); }
  .format button { color: var(--fg); }
  .foot, .failure { padding: 5px 14px 8px; gap: 5px; font-size: 12px; color: var(--subtle); }
  .failure { color: var(--error-color, var(--error)); }
  .foot :global(svg) { color: var(--primary); }
  kbd { font: 500 11px var(--ui-font); padding: 2px 6px; border-radius: 5px; border: 1px solid var(--edge); color: var(--ink-quiet); }
  kbd:first-of-type { margin-left: auto; }
  .mobile button { min-width: var(--hai-touch-target-min); height: var(--hai-touch-target-min); }
  .mobile .tab { max-width: min(160px, 70%); }
  .mobile .tab:not(.selected) .close-tab { display: none; }
  .mobile .brand { font-size: 17px; }
  .mobile .quick-bar { padding-block: 4px; }
  .mobile .placeholder { left: 22px; top: 26px; }
  .mobile .tab-bar { min-height: 48px; }
  .mobile .close-tab { min-width: 32px; }
  .mobile .format button { padding: 0; }
  .mobile .tab [role=tab] { font-size: 14px; }
  dialog { width: min(450px, 92%); background: var(--paper); color: var(--fg); padding: 0; border: 1px solid var(--edge); border-radius: 0; box-shadow: 0 10px 36px #14243c2a; margin: auto; }
  dialog::backdrop { background: #18243949; }
  form { padding: 7px 10px 7px 16px; border-bottom: 1px solid var(--edge); gap: 9px; }
  input { flex: 1; min-width: 0; color: var(--fg); background: transparent; border: none; font-size: 16px; outline: none; }
  .results { padding: 6px; max-height: 54dvh; overflow: auto; }
  .results button { width: 100%; gap: 8px; justify-content: flex-start; }
  .results button:first-child { color: var(--primary); background: var(--surface-tint); }
  p { padding: 16px; color: var(--subtle); }
</style>
