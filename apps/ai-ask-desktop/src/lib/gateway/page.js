// 通过原生注入执行，函数闭包只能使用当前网页和显式参数。
export function installPage({ origin, model, input, send, key }, createParser) {
  if (location.origin !== origin || !window.__aiAskWebModel)
    return
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const find = selector => Array.from(document.querySelectorAll(selector)).find(visible)
  const editor = () => find(input) || find('textarea,[contenteditable="true"]')
  const content = el => (el.hasAttribute('data-slate-editor')
    ? Array.from(el.querySelectorAll('[data-slate-string]'), n => n.textContent).join('')
    : el.value ?? el.textContent ?? '').replaceAll('\u200B', '').trim()
  const submit = () => find({
    deepseek: 'div.ds-button--primary[role="button"]',
    qianwen: 'button[aria-label*="发送"]',
    doubao: 'button[data-testid="chat_input_send_button"]',
  }[model]) || find(send)
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  let path
  let active
  const blocked = () => {
    if (find('iframe[src*="captcha"],[id*="captcha" i],[class*="captcha" i]'))
      return 'challenge'
    if (find('input[type="tel"],[role="dialog"] input[autocomplete="one-time-code"],iframe[src*="/login"]'))
      return 'login'
    return ''
  }

  async function receive(response, current) {
    try {
      if (response.status === 429)
        throw new Error('limit')
      if ([401, 403].includes(response.status))
        throw new Error('login')
      if (!response.ok || !response.body)
        throw new Error('upstream')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      const parser = createParser(model, (part) => {
        current.pending += part
        current.size += part.length
        if (current.size > 512 * 1024)
          throw new Error('upstream')
        current.wake?.()
      })
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done)
          break
        current.reads++
        parser.push(decoder.decode(chunk.value, { stream: true }))
      }
      parser.push(decoder.decode())
      parser.finish()
      if (!current.size)
        throw new Error('empty')
    }
    catch (err) {
      current.error = ['limit', 'login', 'challenge', 'empty'].includes(err.message) ? err.message : 'upstream'
    }
    finally {
      current.end = Date.now()
      current.wake?.()
    }
  }

  async function start({ prompt, resume }) {
    if (active || (resume ? path !== location.pathname : path || !/^\/(?:chat\/?)?$/.test(location.pathname)))
      return { error: 'session' }
    // 等待单页应用完成挂载，避免页面刚加载就输入，用户草稿永远不覆盖。
    for (let i = 0; i < 80 && !editor() && !blocked(); i++)
      await wait(125)
    if (!resume)
      await wait(650)
    const node = editor()
    if (blocked() || !node)
      return { error: blocked() || 'unavailable' }
    if (content(node))
      return { error: 'draft' }
    if (node instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(node, prompt)
      node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }))
    }
    else {
      node.focus()
      if (node.hasAttribute('data-slate-editor')) {
        const selection = document.getSelection()
        const range = document.createRange()
        range.selectNodeContents(node)
        selection.removeAllRanges()
        selection.addRange(range)
        node.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: prompt }))
      }
      else {
        document.execCommand('insertText', false, prompt)
      }
    }
    for (let i = 0; i < 20; i++) {
      await wait(100)
      const button = submit()
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' || content(node) !== prompt)
        continue
      if (blocked() || (resume ? path !== location.pathname : !/^\/(?:chat\/?)?$/.test(location.pathname)))
        return { error: blocked() || 'session' }
      active = { pending: '', reads: 0, size: 0, started: Date.now() }
      window.__aiAskWebModel.receive = response => receive(response, active)
      button.click()
      return { sent: true }
    }
    return { error: blocked() || 'unavailable' }
  }

  async function poll() {
    const current = active
    if (!current)
      return { error: 'session' }
    if (!current.end && !current.pending) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 450)
        current.wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      current.wake = null
    }
    const error = current.error || blocked()
    if (error)
      return { error }
    if (!current.reads && Date.now() - current.started > 24000) {
      const login = find('[data-testid="to_login_button"],a[href^="/sign_in"]')
      return { error: login ? 'login' : 'timeout' }
    }
    // 短暂合并相邻增量，每次传递的 base64url 仍在原生桥的限制内。
    if (!current.end && current.pending.length < 120)
      await wait(24)
    if (current.error)
      return { error: current.error }
    const delta = current.pending.slice(0, 176).replace(/[\uD800-\uDBFF]$/, '')
    current.pending = current.pending.slice(delta.length)
    const done = Boolean(current.end && !current.pending)
    if (done) {
      path = location.pathname
      active = undefined
    }
    return { delta, done, reads: current.reads, end: current.end }
  }

  window[key] = async (request) => {
    if (location.origin !== origin)
      return { error: 'session' }
    return request.action === 'start' ? start(request) : poll()
  }
}
