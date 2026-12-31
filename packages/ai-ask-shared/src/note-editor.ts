/** 只折叠与显式标题相同的首行。返回精确切片，保存时不重建 Markdown。 */
export function titlePrefix(text: string, title: string) {
  if (!title.trim())
    return ''
  const line = /^\uFEFF?(?:[ \t]*\r?\n)* {0,3}([^\r\n]+)(?:\r?\n|$)/.exec(text)
  if (!line || /^[ \t]/.test(line[1]))
    return ''
  const heading = /^#[ \t]+(\S.*)$/.exec(line[1])
  const label = heading ? heading[1].replace(/[ \t]+#+[ \t]*$/, '') : line[1]
  if (label.trim() !== title.trim())
    return ''
  const rest = text.slice(line[0].length)
  const underline = !heading && /^ {0,3}=+[ \t]*(?:\r?\n|$)/.exec(rest)
  if (!heading && /^ {0,3}-+[ \t]*(?:\r?\n|$)/.test(rest))
    return ''
  const prefix = line[0] + (underline ? underline[0] : '')
  return prefix + (/^(?:[ \t]*\r?\n)*/.exec(text.slice(prefix.length))?.[0] ?? '')
}

export function withTitlePrefix(prefix: string, body: string) {
  return prefix && body && !prefix.endsWith('\n') ? `${prefix}\n\n${body}` : prefix + body
}

/** Hai 在渲染中会暂时锁住正文。渲染结束后仍锁住整篇时提供源码编辑，保留不支持的标记。 */
export function watchReadOnly(host: HTMLElement, fallback: () => void) {
  let frame = 0
  function inspect() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!host.isConnected || host.getAttribute('aria-busy') === 'true' || host.getAttribute('aria-invalid') === 'true')
        return
      const blocks = Array.from(host.children)
      if (host.contentEditable === 'false' || (blocks.length && blocks.every(node => node.matches('[contenteditable=false]:not([data-document-fence])'))))
        fallback()
    })
  }
  const observer = new MutationObserver(inspect)
  observer.observe(host, { attributes: true, attributeFilter: ['aria-busy', 'contenteditable'] })
  inspect()
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
  }
}

/** 按下工具按钮时让选区留在正文中，原生下拉框和链接输入框仍可正常获得焦点。 */
export function preserveSelection(container: HTMLElement) {
  function preventBlur(event: MouseEvent) {
    if (event.button !== 0 || !(event.target instanceof Element) || !event.target.closest('.edit-bar button'))
      return
    const selection = window.getSelection()
    const article = container.querySelector('article[contenteditable=true]')
    if (selection?.rangeCount && article?.contains(selection.anchorNode) && article.contains(selection.focusNode))
      event.preventDefault()
  }
  container.addEventListener('mousedown', preventBlur, true)
  return { destroy: () => container.removeEventListener('mousedown', preventBlur, true) }
}
