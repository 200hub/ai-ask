// 通过原生注入执行，函数闭包只能使用当前网页和显式参数。
export function installPage({ origin, model, input, send, key }, createParser, blocked) {
  if (location.origin !== origin || !window.__aiAskWebModel)
    return
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const find = selector => Array.from(document.querySelectorAll(selector)).find(visible)
  const editor = () => find(input) || find('textarea,[contenteditable="true"]')
  function content(el) {
    let text = el.value ?? el.textContent ?? ''
    if (el.hasAttribute('data-slate-editor')) {
      text = Array.from(el.querySelectorAll('[data-slate-string]'), n => n.textContent).join('')
    }
    else if (model === 'doubao' && el.hasAttribute('contenteditable')) {
      // 豆包将多行输入拆成相邻的 p，空行是单独的 <p><br></p>。
      // textContent 会吞掉分段，innerText 又会多出换行。按实际段落还原后仍须逐字校验。
      const rows = Array.from(el.childNodes)
      if (rows.length && rows.every(row => row.nodeName === 'P'))
        text = rows.map(row => row.textContent).join('\n')
    }
    return text.replaceAll('\u200B', '').trim()
  }
  const submit = () => find({
    deepseek: 'div.ds-button--primary[role="button"]',
    qianwen: 'button[aria-label*="发送"]',
    doubao: 'button[data-testid="chat_input_send_button"]',
  }[model]) || find(send)
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  let path
  let active
  const wrongPage = resume => resume ? path !== location.pathname : !/^\/(?:chat\/?)?$/.test(location.pathname)

  const messageSelector = model === 'qianwen' ? '.question-text-card,.chat-answers-card-wrap' : '.ds-message'
  // 仅在没有可交付的网络正文时，从本次提问后已完成的消息中恢复纯文本。
  // 不读取旧消息、推理区域或尚在生成的内容，也不把恢复出的整段文字当作实时流。
  function renderedAnswer(current) {
    if (!current.before || current.size)
      return ''
    const messages = Array.from(document.querySelectorAll(messageSelector)).filter(node => !current.before.has(node) && visible(node))
    if (messages.length !== 2)
      return ''
    const [question, answer] = messages
    if (content(question) !== current.prompt || answer.getAttribute('aria-busy') === 'true')
      return ''
    if (model === 'qianwen') {
      if (!question.matches('.question-text-card') || !answer.matches('.chat-answers-card-wrap')
        || answer.querySelector('.answer-receiving-card,[aria-busy="true"]')) {
        return ''
      }
    }
    else {
      const group = answer.parentElement
      if (!group || group.querySelectorAll('.ds-message').length !== 1 || !group.querySelector('._0a3d93b,[data-testid="copy-message"]'))
        return ''
    }
    const parts = answer.querySelectorAll(model === 'qianwen' ? '.answer-common-card .qk-markdown' : '.ds-markdown')
    if (parts.length !== 1 || !visible(parts[0]) || parts[0].closest('think,[class*="thinking" i],[class*="reasoning" i]'))
      return ''
    // 按可见段落读取以保留换行，不能把隐藏节点的文本拼入回答。
    // eslint-disable-next-line unicorn/prefer-dom-node-text-content
    const text = (parts[0].innerText ?? parts[0].textContent ?? '').trim()
    return text.length <= 512 * 1024 ? text : ''
  }

  async function receive(response, current) {
    current.receiving = true
    let reader
    try {
      if (response.status === 429)
        throw new Error('limit')
      if ([401, 403].includes(response.status))
        throw new Error('login')
      if (!response.ok)
        throw new Error('provider')
      if (!response.body)
        throw new Error('empty')
      reader = response.body.getReader()
      const decoder = new TextDecoder('utf-8', { fatal: true })
      const parser = createParser(model, (part) => {
        current.pending += part
        current.size += part.length
        if (current.size > 512 * 1024)
          throw new Error('upstream')
        current.wake?.()
      })
      for (;;) {
        const chunk = await reader.read().catch(() => {
          throw new Error('interrupted')
        })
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
      // 仅释放响应副本，不阻塞原网页继续读取。
      void reader?.cancel().catch(() => {})
      current.error = ['limit', 'login', 'challenge', 'empty', 'provider', 'interrupted', 'upstream'].includes(err?.message)
        ? err.message
        : 'format'
    }
    finally {
      current.end = Date.now()
      current.wake?.()
    }
  }

  async function start({ prompt, resume }) {
    const gate = blocked()
    if (gate)
      return { error: gate }
    if (active || (!resume && path) || wrongPage(resume))
      return { error: 'session' }
    // 等待单页应用完成挂载，避免页面刚加载就输入，用户草稿永远不覆盖。
    for (let i = 0; i < 80 && !editor() && !blocked(); i++)
      await wait(125)
    if (!resume)
      await wait(650)
    const node = editor()
    if (blocked() || !node)
      return { error: blocked() || 'unavailable' }
    if (wrongPage(resume))
      return { error: 'session' }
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
      const reason = blocked()
      if (reason || wrongPage(resume))
        return { error: reason || 'session' }
      const button = submit()
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' || content(node) !== prompt)
        continue
      active = { pending: '', reads: 0, size: 0, started: Date.now() }
      if (model === 'deepseek' || model === 'qianwen') {
        active.before = new Set(document.querySelectorAll(messageSelector))
        active.prompt = prompt
      }
      const current = active
      current.listener = response => receive(response, current)
      window.__aiAskWebModel.receive = current.listener
      button.click()
      return { sent: true }
    }
    return { error: blocked() || 'unavailable' }
  }

  async function poll() {
    const current = active
    if (!current)
      return { error: blocked() || 'session' }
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
    const gate = blocked()
    if (gate)
      return { error: gate }
    if (current.before && !current.size && (['format', 'interrupted', 'empty'].includes(current.error)
      || (!current.receiving && Date.now() - current.started > 1500))) {
      const text = renderedAnswer(current)
      if (text) {
        if (window.__aiAskWebModel.receive === current.listener)
          window.__aiAskWebModel.receive = null
        current.size = text.length
        current.pending = text
        current.end = Date.now()
        current.error = ''
      }
      else if (current.end && Date.now() - current.end < (model === 'qianwen' ? 4000 : 1600)) {
        await wait(180)
        return { done: false }
      }
    }
    if (current.error && (!current.pending || !['interrupted', 'format'].includes(current.error)))
      return { error: current.error }
    if (!current.end && !current.reads && Date.now() - current.started > 24000) {
      const login = find('[data-testid="to_login_button"],a[href^="/sign_in"]')
      return { error: login ? 'login' : 'timeout' }
    }
    // 短暂合并相邻增量，每次传递的 base64url 仍在原生桥的限制内。
    if (!current.end && current.pending.length < 120)
      await wait(24)
    if (current.error && !current.pending)
      return { error: current.error }
    const delta = current.pending.slice(0, 176).replace(/[\uD800-\uDBFF]$/, '')
    current.pending = current.pending.slice(delta.length)
    const done = Boolean(current.end && !current.pending && !current.error)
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
