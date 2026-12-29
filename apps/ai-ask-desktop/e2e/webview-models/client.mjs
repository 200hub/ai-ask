import { ChildWebviewProxy } from '$lib/utils/childWebview'
import { getDefaultChatTemplate } from '$lib/utils/injection-templates'
import { invoke } from '@tauri-apps/api/core'
import { BUILT_IN_AI_PLATFORMS } from 'ai-ask-shared/platforms'
import { makeChunk, sseDone, sseEvent } from 'tfg-sse'
import { verify } from './fixture.mjs'
import pageSource from './page.js?raw'

const trial = globalThis.__TRIAL__
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const report = data => invoke('proof', { data })
let seq = 1

async function turnStream(site, call, turn, prompt) {
  const fill = await call('fill', { turn, prompt })
  if (!fill.filled) {
    await report({ site, turn, fill })
    throw new Error('fill')
  }
  if (trial.mode !== 'Fixture')
    await pause(800)
  const sent = await call('send', { turn, prompt })
  if (!sent.sent) {
    await report({ site, turn, sent })
    throw new Error('send')
  }
  const id = `chatcmpl-${crypto.randomUUID()}`
  let stats
  const body = new ReadableStream({
    async start(controller) {
      while (true) {
        const { delta, ...state } = await call('poll')
        stats = state
        if (state.failure) {
          await report({ site, turn, failed: state })
          throw new Error('poll')
        }
        if (delta) {
          const chunk = makeChunk(id, site, [{ index: 0, delta: { content: delta }, finish_reason: null }])
          controller.enqueue(sseEvent(JSON.stringify(chunk)))
        }
        if (state.done)
          break
      }
      controller.enqueue(sseEvent(JSON.stringify(makeChunk(id, site, [{ index: 0, delta: {}, finish_reason: 'stop' }]))))
      controller.enqueue(sseDone())
      controller.close()
    },
  })
  return { body, stats: () => stats }
}

async function checkTurn(site, call, turn, code) {
  // 第二次调用只提交追问，不添加首轮短码或历史。
  const prompt = turn === 1
    ? `记住校验码 ${code}。先在第一行只写这八位数字，再分12行介绍十二个月各自的一种时令花，每行约二十字。不用表格。`
    : '刚才我让你记住的八位数字是什么？第一行仅输出原来的八位数字，再用10行分别介绍十种树，每行约二十字。不要引用问题。'
  const start = Date.now()
  const { body, stats } = await turnStream(site, call, turn, prompt)
  const reader = body.getReader()
  let answer = ''
  let first, readsAtFirst, last
  let chunks = 0
  let nextRead = false
  let done = false
  for (;;) {
    const event = await reader.read()
    if (event.done)
      break
    if (event.value === sseDone()) {
      done = true
      continue
    }
    const delta = JSON.parse(event.value.slice(6)).choices[0].delta.content
    if (!delta)
      continue
    answer += delta
    chunks++
    last = Date.now()
    if (first && stats().deltaRead > readsAtFirst && stats().lastRead > first)
      nextRead = true
    if (!first) {
      first = last
      readsAtFirst = stats().reads
      await report({ site, turn, firstMs: first - start, firstSize: delta.length, upstreamOpen: !stats().end, readsAtFirst })
    }
  }
  const { end, reads, http, source, changes, pathChanged } = stats()
  const { transport, initiator, responseEnd } = stats()
  const recalled = answer.normalize('NFKC').trimStart().startsWith(code)
  const live = Boolean(done && source === 'network' && chunks > 1 && first < end && nextRead && (!responseEnd || first < responseEnd))
  await report({
    site,
    turn,
    source,
    transport,
    initiator,
    resourceLeadMs: responseEnd ? responseEnd - first : undefined,
    visibleMatch: stats().visibleMatch,
    http,
    chunks,
    reads,
    changes,
    pathChanged,
    nextRead,
    notices: stats().notices,
    outcome: stats().outcome,
    recalled,
    live,
    done,
    chars: answer.length,
    firstMs: first - start,
    lastMs: last - start,
    leadMs: end ? end - first : null,
  })
  const { notices } = stats()
  const answered = answer.length >= 20 && !notices?.needsLogin && !notices?.limited && !notices?.captcha && !notices?.busy
  return { answer, recalled, live, answered }
}

function passedBothTurns(first, second) {
  return [first, second].every(turn => Boolean(turn?.answered && turn.recalled && turn.live))
}

async function run(site) {
  const platform = BUILT_IN_AI_PLATFORMS.find(item => item.id === site)
  const template = getDefaultChatTemplate(site)
  const url = new URL(platform.url)
  if (site === 'doubao')
    url.pathname = '/chat/'
  const id = `ai-chat-probe-${site}`
  const child = new ChildWebviewProxy(id, url.href, null)
  const scope = { site, origin: url.origin, input: template.actions[0].selector, send: template.actions[1].selector, key: crypto.randomUUID() }
  const call = (action, args = {}) => {
    const requestId = seq++
    const parser = action === 'send' ? trial.parsers[site] : 'null'
    const script = `(${pageSource.replace('export default ', '')})(${JSON.stringify({ ...scope, action, args, requestId })},${parser});`
    return invoke('run_selection_injection', { payload: { id, script }, requestId, documentTimeoutMs: 12000, timeoutMs: 16000 })
  }
  try {
    await child.ensure({ positionLogical: { x: 0, y: 0 }, sizeLogical: { width: 1100, height: 760 }, scaleFactor: 1 })
    await child.show()
    const pid = await invoke('runtime_pid', { id })
    await report({ site, pid, shared: pid === trial.pid })
    if (!pid || pid !== trial.pid)
      throw new Error('runtime')
    const loaded = await child.waitForLoadFinished(20000)
    await pause(3500)
    let status = await call('inspect')
    if (status.draft) {
      await pause(2500)
      status = await call('inspect')
    }
    await report({ site, loaded, status })
    if (trial.mode === 'Inspect')
      return Boolean(loaded && status.watch)
    if (!loaded || !status.watch || !status.editor || !status.fresh || status.atLogin || status.challenge || status.draft)
      return false
    const code = String(10000000 + crypto.getRandomValues(new Uint32Array(1))[0] % 90000000)
    const answer = await checkTurn(site, call, 1, code)
    if (!answer.answered)
      return false
    await pause(1500)
    const followUp = await checkTurn(site, call, 2, code)
    return passedBothTurns(answer, followUp)
  }
  catch (err) {
    await report({ site, failure: String(err).match(/WEBVIEW_READY_TIMEOUT|EXTRACT_TIMEOUT|runtime|origin|size|script|unknown|Missing child|0x\w+|failed to create|fill|send|poll/i)?.[0] || 'native' })
    return false
  }
  finally {
    await child.close().catch(() => {})
  }
}

async function start() {
  await report({ mode: trial.mode, expected: trial.pid })
  const pid = await invoke('runtime_pid', { id: 'main' })
  if (!pid || pid !== trial.pid)
    throw new Error('runtime')
  const results = {}
  if (trial.mode === 'Fixture') {
    for (const site of trial.sites)
      results[site] = await verify(site, checkTurn, report, passedBothTurns)
  }
  else {
    await Promise.all(trial.sites.map(async (site) => {
      results[site] = await run(site)
    }))
  }
  await report({ complete: true, pid, mode: trial.mode, results })
  return Object.values(results).every(Boolean)
}
start().catch(async (error) => {
  await report({ failure: String(error).match(/runtime|fixture|fill|send|poll|TypeError|ReferenceError|SyntaxError/)?.[0] || 'startup' })
  return false
}).then(success => invoke('finish', { success }))
