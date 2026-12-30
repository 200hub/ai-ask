// 在专用子页保存 fetch 引用前安装。仅在用户发送后观察该站自己的回答流。
(() => {
  if (window !== window.top)
    return
  const routes = {
    'https://chat.deepseek.com': ['https://chat.deepseek.com'],
    'https://www.doubao.com': ['https://www.doubao.com'],
    'https://www.qianwen.com': ['https://www.qianwen.com', 'https://chat2.qianwen.com', 'https://chat2-api.qianwen.com'],
  }
  const allowed = routes[location.origin]
  if (!allowed)
    return
  const matches = (name) => {
    try {
      const url = new URL(name, location.href)
      return allowed.includes(url.origin) && (/\/chat\/completion\/?$/.test(url.pathname) || /^\/api\/v\d+\/chat$/.test(url.pathname))
    }
    catch {
      return false
    }
  }
  const original = window.fetch
  const slot = { receive: null }
  window.__aiAskWebModel = slot
  window.fetch = async function (...params) {
    const handler = slot.receive
    const response = await Reflect.apply(original, this, params)
    if (handler && slot.receive === handler && response.url) {
      if (matches(response.url)) {
        slot.receive = null
        try {
          handler(response.clone(), 'fetch')
        }
        catch {
          // 绝不影响页面处理原始响应。
        }
      }
    }
    return response
  }
  // 部分网站通过 XHR 逐段返回文本，仅读取本次发送对应的公开响应，不改写请求。
  const open = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (...params) {
    const result = Reflect.apply(open, this, params)
    const handler = slot.receive
    if (!handler || !matches(params[1]))
      return result
    let controller
    let offset = 0
    let cancelled = false
    const progress = () => {
      if (cancelled)
        return
      if (!controller && slot.receive === handler && this.responseURL && matches(this.responseURL) && (!this.responseType || this.responseType === 'text')) {
        const stream = new ReadableStream({
          start(c) {
            controller = c
          },
          cancel() {
            cancelled = true
            controller = null
          },
        })
        slot.receive = null
        handler({ body: stream, ok: this.status === 200, status: this.status }, 'xhr')
      }
      if (controller && this.responseText.length > offset) {
        // responseText 的增量可能在代理对之间截断；等低位到达后再编码，避免把表情拆成替换字符。
        const part = this.responseText.slice(offset).replace(/[\uD800-\uDBFF]$/, '')
        if (part) {
          controller.enqueue(new TextEncoder().encode(part))
          offset += part.length
        }
      }
    }
    this.addEventListener('progress', progress)
    this.addEventListener('loadend', () => {
      this.removeEventListener('progress', progress)
      progress()
      if (this.status && (!controller || offset === this.responseText.length))
        controller?.close()
      else
        controller?.error(new Error('Stream interrupted'))
    }, { once: true })
    return result
  }
})()
