// 仅在专用测试页运行。正文只传给本地消费端，不记录账号、网络头或对话内容。
export default async ({ site, origin, action, args, requestId, input, send, key }, parse, deliver) => {
  const respond = (value) => {
    if (deliver)
      return deliver(value)
    const encoded = Array.from(new TextEncoder().encode(JSON.stringify(value)), x => String.fromCharCode(x)).join('')
    const packet = btoa(encoded).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
    if (packet.length > 1800)
      location.href = `https://injection.localhost/error?m=size&r=${requestId}`
    else
      location.href = `https://injection.localhost/result?r=${requestId}&d=${packet}`
  }
  try {
    if (location.origin !== origin)
      return respond({ failure: 'origin' })
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
    const all = selector => Array.from(document.querySelectorAll(selector)).filter(visible)
    const first = selector => all(selector)[0]
    const editor = first(input) || first('textarea,[contenteditable="true"]')
    const login = Boolean(first('[data-testid="to_login_button"],a[href^="/sign_in"]'))
      || all('button,a,span,[role="button"],[class*="login" i]').some(el => /^(?:登录|立即登录|登录账号|注册登录|登录[ /或、]+注册|扫码登录|Sign in|Log in)$/i.test(el.textContent?.trim()))
    const history = Boolean(first('a[href*="/chat/s/"],a[href^="/chat/"],a[href*="/c/"],[data-testid="chat_history_item"],[data-testid="chat_list_item"]'))
    const avatar = Boolean(first('[data-testid*="avatar" i],[class*="avatar" i],[data-testid*="user_setting" i],[class*="userInfo"],[class*="user-info"],[class*="userIcon"]'))
    const challenge = Boolean(first('iframe[src*="captcha"],[id*="captcha" i],[class*="captcha" i]'))
    const content = (el) => {
      if (!el)
        return ''
      const value = el.hasAttribute('data-slate-editor')
        ? Array.from(el.querySelectorAll('[data-slate-string]'), node => node.textContent).join('')
        : el.value ?? el.textContent ?? ''
      return value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
    }
    const button = () => first({
      deepseek: 'div.ds-button--primary[role="button"]',
      qianwen: 'button[aria-label*="发送"]',
      doubao: 'button[data-testid="chat_input_send_button"]',
    }[site]) || first(send)
    const fresh = /^\/(?:chat\/?)?$/.test(location.pathname)
    const atLogin = Boolean(first('input[type="tel"],[role="dialog"] input[autocomplete="one-time-code"],iframe[src*="/login"]'))
    const previous = window[key]
    const notices = () => {
      const has = pattern => all('[role="alert"],[role="dialog"],[class*="toast" i],[class*="error" i],span,button,p').some(node => node.childElementCount <= 1 && pattern.test(node.textContent || ''))
      return {
        needsLogin: has(/请先登录|请登录后|登录后继续|登录后使用|登录以继续|登录后可|登录即可|登录后才能|登录后再/),
        busy: has(/服务繁忙|系统繁忙|排队中|网络异常|服务不可用/),
        limited: has(/达到上限|次数已用完|稍后再试|操作频繁|对话次数/),
        captcha: has(/完成验证|安全验证|点击验证|滑块|验证码登录/),
      }
    }
    if (action === 'inspect') {
      return respond({
        login,
        atLogin,
        history,
        sessionLink: Boolean(first('a[href*="/chat/s/"]')),
        avatar,
        challenge,
        fresh,
        watch: Boolean(window.aiAskTrial),
        notices: notices(),
        draft: Boolean(content(editor)),
        editor: editor?.localName,
        send: Boolean(button()),
        accountControl: Boolean(first('[aria-label*="个人"],[aria-label*="账户"],[aria-label*="账号"],[data-testid="user_avatar"]')),
        loginHint: all('div,span,button,a').some(el => !el.childElementCount && /^(?:登录后|登录以|登录即|登录享|登录或注册|注册或登录|登录\\注册|退出登录|请登录|去登录|未登录)/.test(el.textContent?.trim())),
      })
    }
    if (action === 'fill') {
      if (!editor || challenge || atLogin || content(editor) || (!previous && !fresh))
        return respond({ failure: 'not_empty_or_unavailable', editor: Boolean(editor), challenge, atLogin, draft: Boolean(content(editor)), fresh })
      if (args.turn === 2 && (!previous?.finished || previous.path !== location.pathname))
        return respond({ failure: 'session_changed' })
      if (!(editor instanceof HTMLTextAreaElement))
        editor.focus()
      if (editor instanceof HTMLTextAreaElement) {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, args.prompt)
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: args.prompt }))
      }
      else if (editor.hasAttribute('data-slate-editor')) {
        const selection = document.getSelection()
        const range = document.createRange()
        range.selectNodeContents(editor)
        selection.removeAllRanges()
        selection.addRange(range)
        editor.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: args.prompt }))
        await new Promise(resolve => setTimeout(resolve, 180))
      }
      else {
        document.execCommand('insertText', false, args.prompt)
      }
      return respond({ filled: content(editor) === args.prompt })
    }
    if (action === 'send') {
      const btn = button()
      if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true' || challenge || atLogin || content(editor) !== args.prompt)
        return respond({ failure: 'send_unavailable', button: Boolean(btn), matches: content(editor) === args.prompt, atLogin, challenge })
      if (args.turn === 1 ? !fresh || previous : !previous?.finished || previous.path !== location.pathname)
        return respond({ failure: 'session_changed' })
      const selector = {
        deepseek: '.ds-markdown',
        qianwen: '.answer-common-card,[class*="answer-content"],[class*="answerContent"],[class*="markdown" i]',
        doubao: '[data-testid="message_content"],[data-testid="message-content"],[class*="markdown" i]',
      }[site]
      const before = new Set(all(selector))
      const state = { text: '', dom: '', reads: 0, finished: false, started: Date.now(), source: '', offset: 0 }
      window[key] = state
      const wake = () => state.wake?.()
      const observe = async (response) => {
        state.http = response.status
        if (!response.ok || !response.body) {
          state.failed = 'upstream'
          return wake()
        }
        const stream = response.body.pipeThrough(new TransformStream({
          transform(bytes, controller) {
            state.reads++
            state.lastRead = Date.now()
            controller.enqueue(bytes)
          },
          flush() {
            state.rawEnd = Date.now()
          },
        }))
        try {
          await parse(stream, (part) => {
            state.text += part
            state.deltaRead = state.reads
            wake()
          })
        }
        catch (error) {
          const description = String(error)
          state.failed = /登录|sign in|log in/i.test(description) ? 'login_required' : /频繁|次数|rate limit/i.test(description) ? 'rate_limit' : /captcha|验证/i.test(description) ? 'verification' : 'parse'
          state.errorCode = description.match(/\((\d{3,12})\)/)?.[1]
        }
        finally {
          state.end = state.rawEnd || Date.now()
          wake()
        }
      }
      if (!window.aiAskTrial)
        return respond({ failure: 'no_hook' })
      window.aiAskTrial.receive = (response, transport) => {
        state.transport = transport
        state.captured = true
        void observe(response).catch(() => {
          state.failed = 'capture'
          wake()
        })
      }
      const update = () => {
        const nodes = all(selector).filter(el => !before.has(el))
        const node = nodes.findLast(el => /^\s*\d{8}/.test(el.textContent) && !el.textContent.includes(args.prompt))
        const next = node?.textContent?.trim()
        if (next && next !== state.dom) {
          state.dom = next
          state.changes = (state.changes || 0) + 1
          wake()
        }
      }
      const observer = new MutationObserver(update)
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      state.clean = () => {
        observer.disconnect()
        window.aiAskTrial.receive = null
        state.path = location.pathname
        state.finished = true
      }
      btn.click()
      return respond({ sent: true })
    }
    if (action === 'poll' && previous) {
      const s = previous
      if ((!s.end || !s.source) && !s.failed && (!s.source || s.offset >= s.text.length)) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 300)
          s.wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        s.wake = null
      }
      const elapsed = Date.now() - s.started
      // 该探针约定答案以八位数开头。DeepSeek 的增量还可能包含生成状态。
      // 只从本轮页面实际显示的首行与响应流吻合处开始交付，第二轮不传入期望值。
      if (!s.source && s.text) {
        const prefix = s.dom.match(/^\d{8}/)?.[0]
        const pos = site === 'deepseek' ? (prefix ? s.text.lastIndexOf(prefix) : -1) : 0
        if (pos >= 0) {
          s.source = 'network'
          s.offset = pos
        }
      }
      const text = s.source ? s.text : ''
      const delta = text.slice(s.offset, s.offset + 220).replace(/[\uD800-\uDBFF]$/, '')
      s.offset += delta.length
      const done = Boolean(s.end && text.length && s.offset >= text.length && !s.failed)
      const failure = s.failed || (s.end && !text && Date.now() - s.end > 1400 && 'no_text') || (challenge && 'challenge') || (atLogin && 'login') || (elapsed > 30000 && !s.captured && 'no_response') || (elapsed > 90000 && 'timeout')
      if (done || failure)
        s.clean()
      const flow = (failure || done) && performance.getEntriesByType('resource').findLast(e => /\/chat\/completion\b/.test(e.name) && performance.timeOrigin + e.startTime >= s.started - 100)
      return respond({
        delta,
        transport: s.transport,
        deltaRead: s.deltaRead,
        lastRead: s.lastRead,
        visibleMatch: Boolean(s.dom && text.includes(s.dom.slice(0, 8))),
        initiator: flow?.initiatorType,
        responseEnd: flow ? Math.round(performance.timeOrigin + flow.responseEnd) : undefined,
        done,
        failure,
        elapsed,
        source: s.source,
        reads: s.reads,
        http: s.http,
        errorCode: s.errorCode,
        notices: (failure || done) ? notices() : undefined,
        outcome: failure || done
          ? {
              signIn: /sign[_-]?in|login/.test(location.pathname),
              conversation: /\/chat\/s\/|\/chat\/\d|\/c\//.test(location.pathname),
              hidden: document.hidden,
              form: Boolean(editor),
              htmlAnswers: all('.ds-markdown,[class*="markdown" i]').length,
              hasAccount: avatar || history,
              knownFlow: performance.getEntriesByType('resource').some(e => /\/chat\/completion\b/.test(e.name)),
              knownSession: performance.getEntriesByType('resource').some(e => /chat_session\/create/.test(e.name)),
              blocked: Boolean(first('[role="dialog"],[aria-modal="true"]')),
              warning: all('[role="alert"],[class*="error" i]').length,
            }
          : undefined,
        end: s.end,
        changes: s.changes,
        pathChanged: !fresh,
        draft: Boolean(content(editor)),
        login,
        atLogin,
      })
    }
    respond({ failure: 'missing_state' })
  }
  catch {
    respond({ failure: 'script' })
  }
}
