import { i18n } from '$lib/i18n'

export type AddAction = (label: string, run: () => unknown, danger?: boolean) => void
const entries = new WeakMap<HTMLElement, (add: AddAction) => void>()

export function contextActions(node: HTMLElement, register: (add: AddAction) => void) {
  entries.set(node, register)
  return { destroy: () => entries.delete(node) }
}

export function menuLabels() {
  return Object.fromEntries(['copy', 'cut', 'paste', 'all', 'undo', 'redo', 'link', 'address', 'code', 'back', 'refresh', 'failed']
    .map(id => [id, i18n.t(`contextMenu.${id}`)]))
}

/** 菜单复用页面的按钮和业务回调，禁用或隐藏的操作不能从右键绕过。 */
export function pageActions(target: HTMLElement, add: AddAction, editing: boolean, selected: boolean) {
  const t = i18n.t
  const button = (selector: string, label?: string, scope: ParentNode | null = document) => {
    const node = scope?.querySelector<HTMLButtonElement>(selector)
    if (node && !node.matches(':disabled') && node.getClientRects().length)
      add(label || node.getAttribute('aria-label') || node.title || node.textContent, () => node.click())
  }
  if (editing) {
    if (selected && target.isContentEditable) {
      const controls = target.closest('.editor,.quick-editor')
      button('.inline-tools button:first-child,.format button:first-child', t('quickNotes.bold'), controls)
      button('.inline-tools button:nth-child(2),.format > :nth-child(2) button', t('quickNotes.italic'), controls)
    }
    if (target.closest('.editor,.quick-editor'))
      button('[data-source]')
    return
  }
  const dialog = target.closest('dialog[open],[role=dialog]')
  if (dialog) {
    const cancel = Array.from(dialog.querySelectorAll('button')).find(node =>
      node.getAttribute('aria-label') === t('common.close') || node.textContent.trim() === t('common.cancel'))
    if (cancel && !cancel.disabled)
      add(cancel.getAttribute('aria-label') || cancel.textContent.trim(), () => cancel.click())
    return
  }
  for (let node: HTMLElement | null = target; node; node = node.parentElement) {
    const register = entries.get(node)
    if (register)
      return register(add)
  }
  const code = target.closest('pre,code')
  if (code instanceof HTMLElement)
    add(t('contextMenu.code'), () => navigator.clipboard.writeText(code.textContent))
  if (target.closest('.quick')) {
    const tab = target.closest('.tab')
    if (tab) {
      button('[role=tab][aria-selected=false]', t('desktopNotes.open'), tab)
      if (tab.classList.contains('selected'))
        button('[data-placement]')
      button('.close-tab', t('contextMenu.closeTab'), tab)
    }
    button('.quick .plus', t('quickNotes.new'))
    button('.quick [data-find]')
    button('.quick [data-source]')
  }
  else if (target.closest('.library')) {
    button('.library [data-new]')
    button('.library [data-todo]')
    button('.library [data-save]')
    button('.library [data-source]')
    button('.library [data-pin]')
    button('.library [data-refresh]')
    button('.library [data-location]', t('knowledge.settings'))
  }
  else if (target.closest('.note-shell')) {
    button('.note-header .color-dot-btn')
    button('.note-header .close-btn:not(:last-child)')
    button('.note-header .close-btn:last-child')
  }
  else if (target.closest('.gateway')) {
    button('header button', t('gateway.copy'), target.closest('article'))
    const question = target.closest<HTMLElement>('.question')
    if (question)
      add(t('contextMenu.copy'), () => navigator.clipboard.writeText(question.textContent))
    button('.gateway .tools .tool:first-child')
    button('.gateway .web')
    button('.gateway .api', t('gateway.api'))
  }
  else {
    const control = target.closest<HTMLButtonElement>('button:not(:disabled)')
    if (control && !control.matches('.close,.danger,.btn-danger'))
      add(control.getAttribute('aria-label') || control.title || control.textContent, () => control.click())
    button('[data-knowledge]')
    button('.bottom-actions button:first-child')
    button('.bottom-actions button:nth-child(2)')
    button('.bottom-actions button:last-child')
    if (!document.querySelector('[data-knowledge]')) {
      const text = target.closest<HTMLElement>('p,article,.markdown-content')?.textContent
      if (text)
        add(t('contextMenu.copy'), () => navigator.clipboard.writeText(text))
    }
  }
}
