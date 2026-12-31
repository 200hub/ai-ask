<script lang='ts' generics="Note extends QuickNote">
  import type { Snippet } from 'svelte'
  import type { QuickNote, QuickTabs } from './quick-note-tabs'
  import { Tooltip } from '@h-ai/ui/components/compounds/index'
  import { AiDocumentEditor } from '@h-ai/ui/components/scenes/ai/index'
  import { Bold, Check, CodeXml, FileText, Heading2, Italic, LayoutGrid, List, NotebookPen, Plus, Search, X } from '@lucide/svelte'
  import { onMount, tick } from 'svelte'
  import { i18n } from './i18n.svelte'
  import { watchReadOnly } from './note-editor'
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
    syncing?: boolean
    syncFailed?: boolean
    unsynced: (note: Note) => boolean
    copiedVersion: (original: Note, copy: Note) => boolean
    mobile?: boolean
  }
  const { notes, readTabs, writeTabs, save, pin, added, controls, startNew, dismiss, cloud, syncing, syncFailed, unsynced, copiedVersion, mobile }: Props = $props()
  const t = i18n.t
  let ids = $state<string[]>([])
  let offsets: Record<string, number> = {}
  let opened = $state.raw<Note>()
  let content = $state('')
  let dirty = $state(false)
  let composing = $state(false)
  let invalid = $state(false)
  let conflict = $state(false)
  let initialTabs = $state.raw<{ saved: unknown }>()
  let busy = $state(false)
  let saving = $state(false)
  let failed = $state(false)
  let pinFailed = $state(false)
  let ready = $state(false)
  let editorKey = $state(0)
  let preview = $state<HTMLElement | null>(null)
  let source = $state(false)
  let sourceRequired = $state(false)
  let raw = $state<HTMLTextAreaElement>()
  let strip = $state<HTMLDivElement>()
  let search: HTMLDialogElement
  let field: HTMLInputElement
  let query = $state('')
  let searchOpen = $state(false)
  let offset = $state(0)
  const pageSize = 30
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
  const activeTitle = $derived(quickTitle(content, opened) || t(opened ? 'desktopNotes.untitled' : 'quickNotes.new'))
  const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
  const localPending = $derived(dirty || saving || composing)
  const cloudPending = $derived(cloud && current && unsynced(current))
  const status = $derived.by(() => {
    if (localPending)
      return t('quickNotes.saving')
    if (!current)
      return ''
    if (!cloud)
      return t('quickNotes.local')
    if (syncFailed)
      return t('quickNotes.syncFailed')
    if (cloudPending)
      return syncing ? t('quickNotes.sync') : t('desktopNotes.sync.pending')
    return t('desktopNotes.sync.autoSyncSuccess')
  })
  const onDesktop = $derived(current && added?.(current))
  const placement = $derived(mobile ? t('android.notes.pin') : onDesktop ? t('quickNotes.remove') : t('quickNotes.add'))
  const results = $derived.by(() => {
    if (!searchOpen)
      return []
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
    if (source && raw && opened) {
      offsets[opened.id] = raw.selectionStart
      return
    }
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
    if (source && raw) {
      raw.focus()
      const at = opened ? offsets[opened.id] ?? content.length : content.length
      raw.setSelectionRange(at, at)
      return
    }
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
    source = sourceRequired = false
    opened = note
    content = note?.content ?? ''
    invalid = false
    conflict = false
    pinFailed = false
    editorKey++
    void focusEditor()
  }

  function change(value: string) {
    if (value === content)
      return
    content = value
    initialTabs = undefined
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(persist, 240)
  }

  function switchMode(required = false) {
    if (composing || invalid)
      return
    rememberCaret()
    selection = undefined
    sourceRequired = required
    source = required || !source
    void focusEditor()
  }

  $effect(() => {
    const article = preview
    if (article && !source) {
      return watchReadOnly(article, () => {
        if (article === preview)
          switchMode(true)
      })
    }
  })

  // 输入法确定候选词、Hai 完成 Markdown 序列化之前，不能用同步快照替换编辑器。
  function checkInput() {
    invalid = preview?.getAttribute('aria-invalid') === 'true'
    if (invalid)
      failed = true
  }

  function finishComposition() {
    composing = false
    checkInput()
    if (failed && !invalid)
      persist()
  }

  async function remember() {
    if (!ready || disposed || initialTabs)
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

  function requireValidInput() {
    if (composing || invalid)
      throw new Error('Quick note input is not ready to save')
  }

  export function hasSaveError() {
    return failed
  }

  // 只有上一笔落盘后才取下一份正文，避免快速输入时旧回执覆盖新内容。
  export function flush() {
    clearTimeout(timer)
    const write = pending.then(async () => {
      saving = true
      try {
        do {
          requireValidInput()
          if (dirty) {
            const text = content
            if (text !== (opened?.content ?? '') && (opened || text.trim())) {
              const saved = await save(opened, quickTitle(text, opened), text)
              if (opened && saved.id !== opened.id)
                conflict = true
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
        requireValidInput()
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
    initialTabs = undefined
    try {
      await flush()
      if (close) {
        const position = ids.indexOf(close)
        ids = ids.filter(item => item !== close)
        if (opened?.id !== close) {
          await flush()
          return
        }
        id = ids[Math.min(position, ids.length - 1)]
      }
      open(notes.find(note => note.id === id))
      await flush()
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
    const step = event.key === 'ArrowRight' ? 1 : -1
    let next = (ids.indexOf(id) + step + ids.length) % ids.length
    if (event.key === 'Home')
      next = 0
    if (event.key === 'End')
      next = ids.length - 1
    void switchTab(ids[next]).then(() => strip?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
  }

  function find() {
    rememberCaret()
    query = ''
    offset = 0
    searchOpen = true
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
      // 登录后首次拉取可能晚于窗口。等待期间不能把空列表写回最近标签。
      if (!startNew && !notes.length)
        initialTabs = { saved }
      ready = true
      failed = false
      restore(saved)
    }
    catch {
      failed = true
    }
  }

  function restore(saved: unknown) {
    const tabs = restoreTabs(notes, saved)
    ids = tabs.ids
    offsets = tabs.offsets
    open(startNew ? undefined : notes.find(note => note.id === tabs.active))
  }

  $effect(() => {
    if (initialTabs && notes.length && !composing && !invalid && !dirty && !busy) {
      const { saved } = initialTabs
      initialTabs = undefined
      restore(saved)
    }
  })

  $effect(() => {
    if (!strip || !activeTitle)
      return
    const observer = new ResizeObserver(revealTab)
    observer.observe(strip)
    revealTab()
    return () => observer.disconnect()
  })

  $effect(() => {
    if (!ready || !opened || dirty || saving || busy || composing || invalid)
      return
    const original = opened
    if (current?.content !== original.content) {
      const copy = notes.find(note => note.id.startsWith('conflict-') && note.content === original.content && copiedVersion(original, note))
      if (copy) {
        open(copy)
        conflict = true
        persist()
        return
      }
    }
    if (!current) {
      ids = ids.filter(id => notes.some(note => note.id === id))
      open(notes.find(note => note.id === ids.at(-1)))
    }
    else if (opened !== current) {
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
  <header class='top' data-tauri-drag-region>
    <div class='brand' data-tauri-drag-region>
      <NotebookPen size={16} /><span>{t('quickNotes.title')}</span>
    </div>
    {#if ready}
      <div class='tab-bar' data-tauri-drag-region>
        <div class='strip' bind:this={strip} role='tablist' aria-label={t('quickNotes.title')}>
          {#each ids as id (id)}
            {@const selected = opened?.id === id}
            {@const note = selected ? opened : notes.find(item => item.id === id)}
            {#if note}
              {@const label = selected ? activeTitle : note.title.trim() || quickTitle(note.content) || t('desktopNotes.untitled')}
              {@const closeLabel = i18n.format('quickNotes.closeTab', { title: label })}
              <div class='tab' class:selected>
                <button type='button' role='tab' aria-selected={selected} title={label} tabindex={selected ? 0 : -1}
                  onkeydown={event => tabKeys(event, id)} onclick={() => selected ? focusEditor() : switchTab(id)}><span>{label}</span></button>
                <Tooltip portal position='bottom' class='quick-tip' delay={220} content={closeLabel + (selected && !mobile ? ` · ${modifier} W` : '')}>
                  <button type='button' class='close-tab' aria-label={closeLabel} onclick={() => switchTab(undefined, id)}><X size={13} /></button>
                </Tooltip>
              </div>
            {/if}
          {/each}
          {#if !opened}
            <div class='tab selected'>
              <button role='tab' aria-selected='true' type='button' title={activeTitle} onclick={focusEditor}><span>{activeTitle}</span></button>
            </div>
          {/if}
        </div>
        <Tooltip portal position='bottom' class='quick-tip' delay={220} content={t('quickNotes.new') + (mobile ? '' : ` · ${modifier} N`)}>
          <button type='button' class='plus' aria-label={t('quickNotes.new')} disabled={busy} onclick={newTab}><Plus size={17} /></button>
        </Tooltip>
      </div>
    {/if}
    <div class='quick-bar'>
      <Tooltip portal position='bottom' class='quick-tip' delay={220} content={t('knowledge.source')}>
        <button type='button' data-source class:active={source} aria-pressed={source} aria-label={t('knowledge.source')}
          onclick={() => switchMode()} disabled={!ready || invalid || composing}><CodeXml size={16} /></button>
      </Tooltip>
      <Tooltip portal position='bottom' class='quick-tip' delay={220} content={t('quickNotes.search') + (mobile ? '' : ` · ${modifier} K`)}>
        <button type='button' data-find aria-label={t('quickNotes.search')} onclick={find} disabled={!ready}><Search size={16} /></button>
      </Tooltip>
      <Tooltip portal position='bottom' class='quick-tip' delay={220} content={placement}>
        <button type='button' data-placement class:active={onDesktop} aria-label={placement}
          onclick={addToDesktop} disabled={!ready || busy || (!opened && !content.trim())}><LayoutGrid size={16} /></button>
      </Tooltip>
      {@render controls?.()}
    </div>
  </header>
  {#if ready}
    <div class='quick-editor' oncompositionstart={() => { composing = true }} oncompositionend={finishComposition}>
      {#if !source && !content && !opened}
        <span class='placeholder'>{t('quickNotes.placeholder')}</span>
      {/if}
      {#if selection}
        <div class='format' role='group' aria-label={t('quickNotes.format')} style:left={`${selection.x}px`} style:top={`${selection.y}px`}>
          {#each formats as action (action.command)}
            <Tooltip portal class='quick-tip' content={t(action.label)} delay={220}>
              <button type='button' aria-label={t(action.label)} onpointerdown={event => event.preventDefault()} onclick={() => applyFormat(action.command)}><action.icon size={17} /></button>
            </Tooltip>
          {/each}
        </div>
      {/if}
      {#if source}
        <textarea data-markdown bind:this={raw} value={content} aria-label={t('knowledge.source')} spellcheck='false'
          placeholder={t('quickNotes.placeholder')} oninput={event => change(event.currentTarget.value)} onblur={persist}></textarea>
      {:else}
      {#key editorKey}
        <AiDocumentEditor class='quick-document' editable bind:content={() => content, change} bind:previewHost={preview}
          sourceKind='markdown' showOutline={false} showToolbar={false}
          remoteImages={false} allowHtmlTags={false} allowUnsafeCodePreview={false}
          showRunButton={false} enableHighlight={false} fontSize={16} onpreviewblur={persist} onpreviewinput={checkInput} />
      {/key}
      {/if}
    </div>
  {:else if !failed}
    <p role='status'>{t('common.loading')}</p>
  {/if}
  {#if conflict}
    <div class='conflict' role='status'>
      {t('quickNotes.conflict')}
      <Tooltip portal class='quick-tip' content={t('common.close')} delay={220}>
        <button type='button' aria-label={t('common.close')} onclick={() => { conflict = false }}><X size={15} /></button>
      </Tooltip>
    </div>
  {/if}
  {#if failed || pinFailed}
    <div class='failure' role='alert'>
      {invalid ? t('quickNotes.invalid') : failed ? t(ready ? 'quickNotes.saveFailed' : 'errors.loadFailed') : mobile ? t('android.notes.widgetError') : t('desktopNotes.openError')}
      <button type='button' onclick={() => !ready ? initialize() : failed ? persist() : addToDesktop()}>{t('common.retry')}</button>
    </div>
  {:else if ready}
    <div class='foot' class:error={cloud && syncFailed && !localPending}>
      {#if current && !localPending && !cloudPending && !(cloud && syncFailed)}<Check size={13} />{/if}
      <span>{sourceRequired ? t('knowledge.sourceHint') : status}</span>
      {#if !mobile}<kbd title={t('quickNotes.search')}>{modifier} K</kbd><kbd title={t('quickNotes.new')}>{modifier} N</kbd>{/if}
    </div>
  {/if}
  <dialog bind:this={search} onclose={() => searchOpen = false} aria-label={t('quickNotes.search')}>
    <form onsubmit={submitSearch}>
      <Search size={17} />
      <input type='search' oninput={() => offset = 0} bind:this={field} bind:value={query} placeholder={t('quickNotes.search')} aria-label={t('quickNotes.search')} />
      <Tooltip portal position='bottom' class='quick-tip' content={`${t('common.close')} · Esc`} delay={220}>
        <button type='button' aria-label={t('common.close')} onclick={() => search.close()}><X size={17} /></button>
      </Tooltip>
    </form>
    <div class='results'>
      {#each results.slice(offset, offset + pageSize) as note (note.id)}
        <button type='button' onclick={() => selectResult(note.id)}>
          <FileText size={16} /><span>{note.title.trim() || quickTitle(note.content) || t('desktopNotes.untitled')}</span>
        </button>
      {:else}
        <p>{t('quickNotes.noResults')}</p>
      {/each}
    </div>
    {#if results.length > pageSize}
      <div class='result-pages'>
        <button type='button' disabled={offset === 0} onclick={() => offset -= pageSize}>{t('knowledge.prev')}</button>
        <span>{Math.floor(offset / pageSize) + 1} / {Math.ceil(results.length / pageSize)}</span>
        <button type='button' disabled={offset + pageSize >= results.length} onclick={() => offset += pageSize}>{t('knowledge.next')}</button>
      </div>
    {/if}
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
  .top, .quick-bar, .brand, .tab-bar, .tab, .strip, .foot, .failure, .conflict, form, button {
    display: flex; align-items: center;
  }
  .top { flex: none; height: 40px; padding: 0 5px 0 0; user-select: none; border-bottom: 1px solid var(--edge); }
  .brand { flex: none; width: 36px; height: 100%; justify-content: center; color: var(--primary); }
  .brand span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .brand :global(svg), .brand span { pointer-events: none; }
  .quick-bar { margin-left: auto; flex-shrink: 0; gap: 1px; }
  .quick-bar::before { content: ''; height: 15px; border-left: 1px solid var(--edge); margin-right: 5px; }
  .quick :global(.inline-flex) { display: inline-flex; flex-shrink: 0; }
  button, .quick-bar :global(.window-control) {
    color: var(--subtle); background: transparent; border: 0; justify-content: center;
    border-radius: var(--hai-radius-sm); cursor: pointer; height: 30px; min-width: 30px; padding: 0 6px;
    font: inherit; display: inline-flex; align-items: center; flex-shrink: 0;
  }
  button:enabled:hover, .quick-bar :global(.window-control:hover) { background: var(--surface-hover); color: var(--fg); }
  button:disabled { opacity: .45; cursor: default; }
  button.active, .quick-bar :global(.window-control[aria-pressed=true]) { color: var(--primary); background: var(--surface-tint); }
  .tab-bar { flex: 1; height: 100%; min-width: 0; gap: 4px; padding-right: 10px; }
  .strip { flex: 0 1 auto; min-width: 0; gap: 2px; overflow-x: auto; overscroll-behavior-inline: contain; scrollbar-width: none; height: 100%; }
  .tab { flex: none; max-width: min(176px, 100%); align-self: stretch; padding: 2px 3px 0; border-bottom: 2px solid transparent; }
  .tab.selected { border-color: var(--primary); }
  .tab.selected [role=tab] { color: var(--primary); font-weight: 600; }
  .tab [role=tab] { min-width: 0; flex-shrink: 1; font-size: 13px; white-space: nowrap; }
  .close-tab { min-width: 20px; height: 22px; padding: 0; color: var(--ink-quiet); }
  .tab:not(.selected, :hover, :focus-within) .close-tab { opacity: 0; }
  .plus { min-width: 26px; height: 26px; padding: 0; color: var(--primary); }
  .tab button:focus-visible { outline-offset: -2px; }
  button span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  /* Hai 的浮层挂到 body，滚动标签和窄窗口中都能完整显示。 */
  :global(.quick-tip[role=tooltip]) {
    position: fixed; z-index: var(--hai-z-tooltip, 9999); margin: 0; padding: 5px 9px;
    max-width: min(22rem, calc(100vw - 16px)); color: var(--color-base-100); background: var(--color-base-content);
    border: none; border-radius: var(--hai-radius-sm); pointer-events: none; overflow-wrap: anywhere;
    font: 12px/1.5 var(--ui-font); box-shadow: var(--shadow-panel);
  }
  .quick-editor { position: relative; flex: 1; min-height: 0; overflow: auto; user-select: text; }
  .quick-editor textarea { display:block; box-sizing:border-box; width:100%; height:100%; padding:12px 16px; border:none; resize:none; color:inherit; background:var(--paper); outline:none; font:15px/1.75 Consolas,monospace; }
  .quick-editor :global(.quick-document) { border: 0; border-radius: 0; box-shadow: none; background: var(--paper); }
  .quick-editor :global(.quick-document [role=document]) { max-width:none; min-height:100%; padding:10px 16px 24px; }
  .quick-editor :global(.quick-document [role=document] > :first-child) { margin-top: 0; }
  .placeholder { position: absolute; pointer-events: none; top: 15px; left: 16px; color: var(--ink-quiet); font-size: 15px; z-index: 1; }
  .format { display: flex; position: fixed; transform: translateX(-50%); gap: 2px; z-index: var(--hai-z-dropdown); padding: 4px;
    background: var(--paper); border: 1px solid var(--edge); box-shadow: var(--shadow-panel); }
  .format button { color: var(--fg); }
  .foot, .failure, .conflict { flex: none; padding: 3px 12px 5px; gap: 5px; font-size: 12px; line-height: 16px; color: var(--subtle); }
  .conflict { color: var(--color-warning); background: var(--soft); padding-block: 2px; }
  .conflict > :global(.inline-flex) { margin-left: auto; }
  .failure, .foot.error { color: var(--color-error); }
  .foot :global(svg) { color: var(--primary); }
  kbd { font: 500 11px var(--ui-font); padding-inline: 3px; color: var(--ink-quiet); }
  kbd:first-of-type { margin-left: auto; }
  .mobile .top { height: calc(var(--hai-touch-target-min) + 5px); }
  .mobile button { min-width: var(--hai-touch-target-min); height: var(--hai-touch-target-min); }
  .mobile .tab { max-width: min(160px, 100%); }
  .mobile .tab:not(:only-child) { max-width: min(160px, max(108px, 50% - 1px)); }
  .mobile .tab:not(.selected) .close-tab { display: none; }
  .mobile .brand { display: none; }
  .mobile .tab-bar { gap: 0; padding-right: 0; }
  .mobile .quick-bar::before { display: none; }
  .mobile .close-tab { min-width: 32px; }
  .mobile .format button { padding: 0; }
  .mobile .tab [role=tab] { font-size: 14px; }
  dialog { width: min(450px, 92%); background: var(--paper); color: var(--fg); padding: 0; border: 1px solid var(--edge); border-radius: 0; box-shadow: 0 10px 36px #14243c2a; margin: auto; }
  dialog::backdrop { background: #18243949; }
  form { padding: 7px 10px 7px 16px; border-bottom: 1px solid var(--edge); gap: 9px; }
  input { flex: 1; min-width: 0; color: var(--fg); background: transparent; border: none; font-size: 16px; outline: none; }
  .result-pages { display:flex; align-items:center; justify-content:space-evenly; padding:6px; font-size:13px; }
  .results { padding: 6px; max-height: 54dvh; overflow: auto; }
  .results button { width: 100%; gap: 8px; justify-content: flex-start; }
  .results button:first-child { color: var(--primary); background: var(--surface-tint); }
  p { padding: 16px; color: var(--subtle); }
</style>
