// 按 Token-Free Gateway 769399b 的三种响应格式裁剪，许可证随 public/licenses 一起交付。
// 只处理文本事件。网页的登录、请求发送、工具调用均不在这里执行。
export function createParser(model, output) {
  let buffer = ''
  let event = ''
  let mode = 'text'
  let last = ''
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

  function cumulative(text) {
    if (typeof text === 'string' && text) {
      emit(text.startsWith(last) ? text.slice(last.length) : text)
      last = text
    }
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
      const message = messages.findLast(m => m?.content && !/think|status|search|reason/i.test(String(m.mime_type ?? m.type ?? '')))
      if (message)
        cumulative(message.content)
      return
    }
    if (data.choices?.[0]?.delta?.content)
      emit(data.choices[0].delta.content)
    else
      cumulative(inner?.text ?? inner?.content ?? inner?.delta ?? data.communication?.text ?? data.text ?? data.content ?? data.delta)
  }

  function doubao(data) {
    if (event === 'CHUNK_DELTA') {
      emit(data.text)
    }
    else if (event === 'STREAM_CHUNK') {
      data.patch_op?.forEach(patch => emit(patch.patch_value?.tts_content))
    }
    else if (event === 'STREAM_MSG_NOTIFY') {
      data.content?.content_block?.forEach(block => emit(block.content?.text_block?.text))
    }
    else if (data.event_type === 2001) {
      const result = JSON.parse(data.event_data)
      if (!result.is_finish && [2001, 2008].includes(result.message?.content_type))
        emit(JSON.parse(result.message.content).text)
    }
  }

  function line(raw) {
    const text = raw.trim()
    if (!text) {
      event = ''
      return
    }
    if (text.startsWith('event:')) {
      event = text.slice(6).trim()
      return
    }
    // 会话标题等控制事件可能紧跟在最后一个正文片段之后。
    if (model === 'deepseek' && /title|finish|close|ready|session|metadata/i.test(event))
      return
    if (!text.startsWith('data:') || text === 'data: [DONE]' || text === 'data:')
      return
    const data = JSON.parse(text.slice(5))
    if (event === 'STREAM_ERROR' || event === 'error' || data.error || data.error_code || (typeof data.code === 'number' && data.code)) {
      const error = String(data.error_msg || data.message || data.error?.message || '')
      if ([710022002, 710022004].includes(Number(data.error_code)) || /频繁|次数|上限|rate limit/i.test(error))
        throw new Error('limit')
      if (/验证|captcha/i.test(error))
        throw new Error('challenge')
      if (/登录|sign in|log in/i.test(error))
        throw new Error('login')
      throw new Error('upstream')
    }
    if (model === 'deepseek')
      deepseek(data)
    else if (model === 'qianwen')
      qianwen(data)
    else
      doubao(data)
  }

  return {
    push(value) {
      const lines = (buffer + value).split('\n')
      buffer = lines.pop() || ''
      if (buffer.length > 1048576)
        throw new Error('upstream')
      for (const part of lines)
        line(part)
    },
    finish() {
      if (buffer)
        line(buffer)
      if (!closing && pending)
        output(pending)
    },
  }
}
