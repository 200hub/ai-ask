export function installContextMenu(labels, contextual) {
  // 主窗口和远端网页共用这个独立函数。网页侧只接收翻译后的字符串，不接入原生调用。
  let menu
  let current = -1
  let items = []
  let anchor
  function close() {
    menu?.remove()
    menu = undefined
    items = []
    current = -1
  }
  function highlight(index) {
    current = index
    items.forEach((item, i) => {
      item.style.background = i === current ? 'var(--accent-soft,rgba(90,120,200,.18))' : 'transparent'
    })
    items[index]?.scrollIntoView({ block: 'nearest' })
  }
  function key(event) {
    if (!menu)
      return
    const last = items.length - 1
    if (event.key === 'ArrowDown') {
      highlight(current >= last ? 0 : current + 1)
    }
    else if (event.key === 'ArrowUp') {
      highlight(current <= 0 ? last : current - 1)
    }
    else if (event.key === 'Home' || event.key === 'End') {
      highlight(event.key === 'Home' ? 0 : last)
    }
    else if (event.key === 'Enter' || event.key === ' ') {
      items[Math.max(current, 0)]?.click()
    }
    else {
      close()
      if (event.key !== 'Escape')
        return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  function outside(event) {
    if (menu && !event.composedPath().includes(menu))
      close()
  }
  function show(event) {
    event.preventDefault()
    event.stopImmediatePropagation()
    close()
    const target = event.composedPath().find(node => node instanceof HTMLElement)
    if (!target || !document.body)
      return
    anchor = target
    const t = typeof labels === 'function' ? labels() : labels
    const actions = []
    const add = (label, run, danger = false) => {
      if (label && !actions.some(item => item.label === label))
        actions.push({ label, run, danger })
    }
    const field = target.closest('textarea,input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit],[type=file],[type=color])')
    const editor = field || (target.isContentEditable && target.closest('[contenteditable=true],[contenteditable=""],[contenteditable=plaintext-only]'))
    const writable = editor && !editor.disabled && !editor.readOnly
    const secret = field?.type === 'password'
    const selection = window.getSelection()
    const selected = field
      ? field.selectionStart !== null && field.selectionEnd > field.selectionStart
      : selection?.rangeCount && !selection.isCollapsed && (!editor || editor.contains(selection.anchorNode))
    const exec = (command, value) => {
      if (editor && !editor.contains(document.activeElement))
        editor.focus({ preventScroll: true })
      document.execCommand(command, false, value)
    }
    if (writable) {
      const history = editor.closest('.document')?.querySelectorAll('.edit-bar .tools:first-child button')
      for (const [i, command] of ['undo', 'redo'].entries()) {
        if (history?.length && !field) {
          if (history[i] && !history[i].disabled)
            add(t[command], () => history[i].click())
        }
        else if (document.queryCommandEnabled(command)) {
          add(t[command], () => exec(command))
        }
      }
      if (selected && !secret)
        add(t.cut, () => exec('cut'))
    }
    if (selected && !secret)
      add(t.copy, () => exec('copy'))
    if (writable) {
      add(t.paste, async () => {
        const text = await navigator.clipboard.readText()
        if (text && editor.isConnected && editor.contains(document.activeElement))
          exec('insertText', text)
      })
    }
    if (editor && !editor.disabled)
      add(t.all, () => field ? field.select() : exec('selectAll'))
    const link = target.closest('a[href]')
    if (link && /^https?:$/.test(link.protocol))
      add(t.link, () => navigator.clipboard.writeText(link.href))
    if (contextual) {
      contextual(target, add, !!editor, !!selected)
    }
    else if (!editor) {
      const code = target.closest('pre,code')
      if (code)
        add(t.code, () => navigator.clipboard.writeText(code.textContent))
      add(t.address, () => navigator.clipboard.writeText(location.href))
      if (window.history.length > 1)
        add(t.back, () => window.history.back())
      add(t.refresh, () => location.reload())
    }
    if (!actions.length)
      return

    const layer = document.createElement('div')
    layer.dataset.askMenu = ''
    layer.style.cssText = 'all:initial;position:fixed;z-index:2147483647;inset:auto;display:block;margin:0;padding:0;border:0;background:none;max-width:100vw'
    const root = layer.attachShadow({ mode: 'open' })
    const list = document.createElement('div')
    list.setAttribute('role', 'menu')
    list.style.cssText = 'color-scheme:light dark;min-width:min(172px,85vw);max-width:min(300px,95vw);max-height:90vh;overflow:auto;background:var(--bg-primary,Canvas);color:var(--text-primary,CanvasText);font:14px/1.5 system-ui,sans-serif;padding:5px;border-radius:11px;border:1px solid var(--border-color,#8885);box-shadow:0 6px 24px #0002;user-select:none'
    root.append(list)
    layer.onmousedown = e => e.preventDefault()
    menu = layer
    actions.forEach(({ label, run, danger }, index) => {
      const item = document.createElement('button')
      item.type = 'button'
      item.setAttribute('role', 'menuitem')
      item.textContent = label
      item.style.cssText = 'display:block;box-sizing:border-box;text-align:start;width:100%;cursor:pointer;padding:7px 12px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;color:inherit;background:transparent;font:inherit;border:0;border-radius:7px'
      if (danger)
        item.style.color = 'var(--error-color,#ce4135)'
      item.onpointerenter = () => highlight(index)
      item.onclick = async () => {
        if (menu !== layer || !anchor.isConnected)
          return close()
        try {
          const result = run()
          await result
          if (menu === layer)
            close()
        }
        catch {
          item.textContent = t.failed
          setTimeout(() => {
            if (menu === layer)
              close()
          }, 1800)
        }
      }
      list.append(item)
      items.push(item)
    })
    const container = target.closest('dialog[open]') || document.body
    container.append(layer)
    if (typeof layer.showPopover === 'function') {
      layer.popover = 'manual'
      layer.showPopover()
    }
    const rect = target.getBoundingClientRect()
    const keyboard = !event.clientX && !event.clientY
    layer.style.left = `${Math.max(4, Math.min(keyboard ? rect.left : event.clientX, innerWidth - layer.offsetWidth - 5))}px`
    layer.style.top = `${Math.max(4, Math.min(keyboard ? rect.bottom : event.clientY, innerHeight - layer.offsetHeight - 5))}px`
    if (keyboard)
      highlight(0)
  }
  const handlers = { contextmenu: show, pointerdown: outside, keydown: key, blur: close, resize: close, scroll: outside, pagehide: close }
  for (const [type, handler] of Object.entries(handlers))
    window.addEventListener(type, handler, type !== 'blur')
  return () => {
    close()
    for (const [type, handler] of Object.entries(handlers))
      window.removeEventListener(type, handler, type !== 'blur')
  }
}
