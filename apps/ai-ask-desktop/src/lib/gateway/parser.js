// 按 Token-Free Gateway 769399b 的三种响应格式裁剪，许可证随 public/licenses 一起交付。
// 只处理文本事件。网页的登录、请求发送、工具调用均不在这里执行。
export function createParser(model, output) {
  let buffer = ''
  let event = ''
  let mode = 'text'
  let last = ''
  let latest = ''
  let protocol = ''
  let expectsEnd = false
  let ended = false
  let pending = ''
  let closing = ''

  function emit(text) {
    if (typeof text !== 'string' || !text)
      return
    // 处理跨事件的思考标签、工具标签和不完整的 Markdown 尖括号。
    pending += text
    while (pending) {
      if (closing) {
        const end = pending.indexOf(closing)
        if (end < 0) {
          pending = pending.slice(-closing.length)
          return
        }
        pending = pending.slice(end + closing.length)
        closing = ''
      }
      const open = pending.indexOf('<')
      if (open < 0) {
        output(pending)
        pending = ''
        return
      }
      if (open)
        output(pending.slice(0, open))
      pending = pending.slice(open)
      const end = pending.indexOf('>')
      if (end < 0 && pending.length < 128)
        return
      const tag = pending.match(/^<(think|thinking|redacted_thinking|tool_call|thought)\b[^>]*>/i)
      if (tag) {
        closing = `</${tag[1]}>`
        pending = pending.slice(tag[0].length)
      }
      else {
        output('<')
        pending = pending.slice(1)
      }
    }
  }

  // 千问国内版的正文是累计快照。只交付新增长度，旧版本不得再次拼接到答案中。
  // 网站会在末尾追加分隔线、引导语和按钮；仅暂留可能属于控件的尾部，不延迟普通正文。
  function cumulative(text, final = false) {
    if (typeof text !== 'string' || !text)
      return
    if (!final) {
      if (latest.startsWith(text))
        return
      latest = text
    }
    // 先暂留尚未收齐的控件，再剥离连续控件。若下一帧补成普通链接，仍交付原始 Markdown。
    if (!final) {
      const start = text.lastIndexOf('[')
      if (start >= 0) {
        const index = text[start - 1] === '[' ? start - 1 : start
        const tail = text.slice(index).toLowerCase()
        if ('[[inline_action_reply_'.startsWith(tail) || '[(doc_common_card_'.startsWith(tail)
          || /^\[\[inline_action_reply_\d*\]?$|^\[\(doc_common_card_\d*\)?$/.test(tail)) {
          text = text.slice(0, index)
        }
      }
    }
    // 一帧内可能同时有文档卡片、分隔线、引导语和回复按钮。暂留未完整的分隔线后，
    // 从右向左依次剥离，不能把前面的文档卡片当作正文提前发出。
    if (!final)
      text = text.replace(/\n\n---\n[^\n]{0,400}\n?$/, '').replace(/\n\n-{0,3}$/, '').replace(/\n$/, '')
    while (text.trimEnd().endsWith(']')) {
      const end = text.trimEnd()
      const marker = /(?:\[\[inline_action_reply_\d{1,16}\]\]|\[\(doc_common_card_\d{1,16}\)\])$/i.exec(end.slice(-48))
      if (!marker)
        break
      text = end.slice(0, -marker[0].length).replace(/\n\n---\n[^\n]{0,400}\n?$/, '').trimEnd()
    }
    if (last.startsWith(text))
      return
    // 已经向客户端发出的部分不可撤回，遇到覆盖式改写明确失败，防止静默返回两份正文。
    if (!text.startsWith(last))
      throw new Error('interrupted')
    emit(text.slice(last.length))
    last = text
  }

  function deepseek(data) {
    const path = data.p ?? ''
    const value = data.v
    if (data.o === 'BATCH' && Array.isArray(value)) {
      for (const op of value)
        deepseek(op)
      return
    }
    const fragments = value?.response?.fragments ?? (Array.isArray(value) && path.endsWith('fragments') ? value : null)
    if (Array.isArray(fragments)) {
      for (const part of fragments) {
        mode = /^(?:RESPONSE|TEXT|ANSWER|CONTENT)$/i.test(part.type) ? 'text' : 'hidden'
        if (mode === 'text')
          emit(part.content)
      }
      return
    }
    if (path.includes('reasoning') || data.type === 'thinking')
      mode = 'hidden'
    if (path === 'response/content' || data.type === 'text')
      mode = 'text'
    if (data.choices?.[0]?.delta?.content)
      emit(data.choices[0].delta.content)
    else if (mode === 'text' && (!path || path.endsWith('content')))
      emit(value ?? data.content)
  }

  function qianwen(data) {
    const inner = data.data
    const messages = inner?.messages
    if (Array.isArray(messages)) {
      if (messages.some(m => m?.mime_type === 'signal/post'))
        expectsEnd = true
      const message = messages.findLast(m => typeof m?.content === 'string' && m.content
        && !/^(?:bar|signal)\/|think|status|search|reason/i.test(String(m.mime_type ?? m.type ?? '')))
      if (message)
        cumulative(message.content)
      return
    }
    if (data.choices?.[0]?.delta?.content)
      emit(data.choices[0].delta.content)
    else if (typeof (inner?.delta ?? data.delta) === 'string')
      emit(inner?.delta ?? data.delta)
    else
      cumulative(inner?.text ?? inner?.content ?? data.communication?.text ?? data.text ?? data.content)
  }

  // 同一条回复同时下发显示文本、朗读文本和旧版事件。按协议选择一路，不按文本去重。
  function doubao(data) {
    if (event === 'SSE_ACK')
      expectsEnd = true
    if (event === 'SSE_REPLY_END' && Object.hasOwn(data, 'answer_finish_attr'))
      ended = true
    const textBlock = block => emit(block?.content?.text_block?.text)
    if (event === 'STREAM_MSG_NOTIFY' || event === 'STREAM_CHUNK' || event === 'CHUNK_DELTA') {
      if (protocol === 'legacy')
        return
      protocol = 'display'
      if (event === 'STREAM_MSG_NOTIFY') {
        data.content?.content_block?.forEach(textBlock)
      }
      else if (event === 'STREAM_CHUNK') {
        // 首次补丁可能携带第二个字。tts_content 还会重复随后的 CHUNK_DELTA。
        for (const patch of data.patch_op ?? []) {
          const blocks = patch.patch_value?.content_block
          if (Array.isArray(blocks))
            blocks.forEach(textBlock)
          else
            textBlock(blocks)
        }
      }
      else {
        emit(data.text)
      }
    }
    else if (data.event_type === 2001 && protocol !== 'display') {
      const result = JSON.parse(data.event_data)
      if (!result.is_finish && [2001, 2008].includes(result.message?.content_type)) {
        protocol = 'legacy'
        emit(JSON.parse(result.message.content).text)
      }
    }
  }

  // 有些站点用成功 HTTP 状态携带业务错误。只识别错误类别，不把原始报文或跳转地址交给调用方。
  function checkStatus(data) {
    const ret = Array.isArray(data.ret) ? data.ret[0] : data.ret
    const code = data.error_code ?? data.error?.code ?? data.code
    const rejected = typeof ret === 'string' && !/^success\b/i.test(ret)
    if (!rejected && event !== 'STREAM_ERROR' && event !== 'error' && !data.error
      && (!data.error_code || data.error_code === '0') && !(typeof data.code === 'number' && data.code)) {
      return
    }
    const reason = [ret, code, data.error_msg, data.message, data.error?.message].join(' ')
    if ([429, 710022002, 710022004].includes(Number(code)) || /频繁|次数|上限|(?:rate|traffic)[ _-]?limit/i.test(reason))
      throw new Error('limit')
    if (/验证|captcha|user_validate|rgv587|challenge/i.test(reason))
      throw new Error('challenge')
    if (Number(code) === 401 || /登录|sign[ _-]?in|log[ _-]?in|session_expired/i.test(reason))
      throw new Error('login')
    if (model === 'qianwen' && rejected && data.data?.url)
      throw new Error('challenge')
    throw new Error('provider')
  }

  function line(raw) {
    const text = raw.trim()
    if (!text) {
      event = ''
      return
    }
    if (text.startsWith('event:')) {
      event = text.slice(6).trim()
      if (model === 'qianwen' && event === 'complete')
        ended = true
      return
    }
    // 会话标题等控制事件可能紧跟在最后一个正文片段之后。
    if (model === 'deepseek' && /title|finish|close|ready|session|metadata/i.test(event))
      return
    // 网站可能只返回一份 JSON（包括 HTTP 200 内的业务错误）。
    if (!text.startsWith('data:') && !text.startsWith('{'))
      return
    const payload = text.startsWith('{') ? text : text.slice(5).trim()
    if (payload === '[DONE]') {
      ended = true
      return
    }
    if (!payload)
      return
    const data = JSON.parse(payload)
    if (!data || typeof data !== 'object')
      throw new Error('format')
    checkStatus(data)
    if (model === 'deepseek')
      deepseek(data)
    else if (model === 'qianwen')
      qianwen(data)
    else
      doubao(data)
  }

  return {
    push(value) {
      const lines = (buffer + value).split(/\r\n|[\r\n]/)
      buffer = lines.pop() || ''
      // CRLF 可能被拆在两次读取之间，保留尾部的 CR，避免把下一段当成新事件。
      if (value.endsWith('\r'))
        buffer = `${lines.pop() ?? ''}\r`
      if (buffer.length > 1048576)
        throw new Error('upstream')
      for (const part of lines)
        line(part)
    },
    finish() {
      if (buffer)
        line(buffer)
      if (expectsEnd && !ended)
        throw new Error('interrupted')
      if (model === 'qianwen')
        cumulative(latest, true)
      if (!closing && pending)
        output(pending)
    },
  }
}
