import type { Message } from './turn'
import { configStore } from '$lib/stores/config.svelte'
import { WEB_MODELS } from '$lib/utils/constants'
import { resolveProxyUrl } from '$lib/utils/proxy'
import { ModelPage } from './transport'
import { planTurn } from './turn'

export type Model = typeof WEB_MODELS.ids[number]
type Client = 'app' | 'api'
interface Session { page: ModelPage, history: Message[], idle?: ReturnType<typeof setTimeout> }

const sessions = new Map<string, Session>()
const running = new Map<Model, { client: Client, cancel: () => void }>()

export function discard(client: Client, model: Model) {
  const key = client + model
  const session = sessions.get(key)
  if (session) {
    sessions.delete(key)
    clearTimeout(session.idle)
    return session.page.close()
  }
}

export function resetClient(client: Client) {
  for (const model of WEB_MODELS.ids) {
    const job = running.get(model)
    if (job?.client === client)
      job.cancel()
    void discard(client, model)
  }
}

export function failureCode(error: unknown) {
  const supported = ['login', 'challenge', 'limit', 'timeout', 'draft', 'unavailable', 'empty', 'busy', 'cancelled', 'too_large', 'session', 'provider', 'interrupted', 'format', 'webview']
  return error instanceof Error && supported.includes(error.message) ? error.message : 'upstream'
}

export async function chat(
  client: Client,
  model: Model,
  messages: Message[],
  signal: AbortSignal,
  onDelta: (text: string) => void | Promise<void>,
) {
  if (!configStore.config.gatewayEnabled)
    throw new Error('cancelled')
  if (running.has(model))
    throw new Error('busy')
  if (signal.aborted)
    throw new Error('cancelled')
  const key = client + model
  let session = sessions.get(key)
  const proxy = resolveProxyUrl(configStore.config.proxy)
  const { resume, prompt } = planTurn(messages, session?.page.proxy === proxy ? session.history : [])
  if (!prompt || prompt.length > WEB_MODELS.maxPrompt)
    throw new Error('too_large')
  let stopped = ''
  const cancel = () => {
    if (running.get(model)?.cancel !== cancel)
      return
    stopped ||= 'cancelled'
    // 原生轮询在子页关闭后仍可能等到超时。先摘除本轮专用页，再允许新请求进入。
    void discard(client, model)
    running.delete(model)
  }
  running.set(model, { client, cancel })
  signal.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => {
    stopped ||= 'timeout'
    cancel()
  }, WEB_MODELS.replyTimeout)
  try {
    if (session && !resume) {
      await discard(client, model)
      session = undefined
    }
    if (stopped)
      throw new Error(stopped)
    if (!session) {
      session = { page: new ModelPage(model, proxy), history: [] }
      sessions.set(key, session)
      await session.page.open()
    }
    else {
      clearTimeout(session.idle)
      await session.page.show()
    }
    if (stopped)
      throw new Error(stopped)
    const { page } = session
    const result = await page.call({ action: 'start', prompt, resume })
    if (!result.sent)
      throw new Error('unavailable')
    let answer = ''
    for (;;) {
      const { delta, done } = await page.call({ action: 'poll' })
      if (stopped)
        throw new Error(stopped)
      if (delta) {
        answer += delta
        await onDelta(delta)
        if (stopped)
          throw new Error(stopped)
      }
      if (done)
        break
    }
    if (!answer.trim())
      throw new Error('empty')
    await page.hide()
    // 最后一段交付期间也可能断开连接，不能给已关闭的会话设置回收计时器。
    if (stopped)
      throw new Error(stopped)
    session.history = [...messages, { role: 'assistant', content: answer }]
    session.idle = setTimeout(() => void discard(client, model), WEB_MODELS.idleMs)
    return answer
  }
  catch (error) {
    // 已经取消的请求可能晚于下一轮返回，不能关闭替代它的新页面。
    if (running.get(model)?.cancel === cancel)
      await discard(client, model)
    throw stopped ? new Error(stopped) : error
  }
  finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
    if (running.get(model)?.cancel === cancel)
      running.delete(model)
  }
}
