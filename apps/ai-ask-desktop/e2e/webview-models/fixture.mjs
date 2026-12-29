import { parseDeepSeekStream } from 'tfg-providers/deepseek/stream.ts'
import { parseDoubaoStream } from 'tfg-providers/doubao/stream.ts'
import { parseQwenCnStream } from 'tfg-providers/qwen-cn/stream.ts'
import execute from './page.js'

const parsers = { deepseek: parseDeepSeekStream, qianwen: parseQwenCnStream, doubao: parseDoubaoStream }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

function frame(site, delta, full) {
  const event = site === 'doubao' ? 'event: CHUNK_DELTA\n' : ''
  const data = {
    deepseek: { v: delta },
    doubao: { text: delta },
    qianwen: { data: { messages: [{ content: full }] } },
  }[site]
  return `${event}data: ${JSON.stringify(data)}\n\n`
}

// 只在宿主的本地文档运行，模拟输入、点击和可控的上游时序。不会请求站点。
export async function verify(site, checkTurn, report, passedBothTurns) {
  const input = document.createElement('textarea')
  input.readOnly = true
  const button = document.createElement('button')
  document.body.replaceChildren(input, button)
  const scope = { site, origin: location.origin, input: 'textarea', send: 'button', key: crypto.randomUUID() }
  const call = (action, args = {}) => execute({ ...scope, action, args }, parsers[site], value => value)
  const code = '12345678'
  let saved
  let turn = 0
  let mode = 'stream'
  let expected
  let blind = false
  window.aiAskTrial = { receive: null }
  button.onclick = () => {
    turn++
    if (turn === 1)
      saved = input.value.match(/\d{8}/)?.[0]
    if (turn === 2)
      blind = !input.value.includes(saved)
    input.value = ''
    const pieces = [saved, '\n春天的花🌷', '夏天的树🌳与冬天的雪。']
    expected = pieces.join('')
    const node = document.createElement('div')
    node.className = 'ds-markdown'
    document.body.append(node)
    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      async start(controller) {
        if (mode === 'stream') {
          if (site === 'deepseek')
            controller.enqueue(encoder.encode(frame(site, '准备中', '')))
          let text = ''
          for (const piece of pieces) {
            text += piece
            node.textContent = text
            controller.enqueue(encoder.encode(frame(site, piece, text)))
            await wait(180)
          }
        }
        else if (mode === 'buffered') {
          expected = `${saved + '甲'.repeat(211)}🌼${'乙'.repeat(260)}`
          node.textContent = expected
          controller.enqueue(encoder.encode(frame(site, expected, expected)))
        }
        else {
          controller.enqueue(encoder.encode('event: STREAM_ERROR\ndata: {"error_code":710022002,"error_msg":"次数已用完"}\n\n'))
        }
        controller.close()
      },
    })
    window.aiAskTrial.receive(new Response(stream), 'fixture')
  }
  const check = async (index) => {
    const result = await checkTurn(site, call, index, code)
    return { ...result, exact: result.answer === expected }
  }
  const one = await check(1)
  const two = await check(2)
  const first = one.exact && one.recalled && one.live
  const second = two.exact && passedBothTurns(one, two) && !passedBothTurns(one, { ...two, recalled: false })
  const old = window[scope.key]
  delete window[scope.key]
  const reset = (await call('fill', { prompt: 'test', turn: 2 })).failure === 'session_changed'
  mode = 'buffered'
  const single = await check(1)
  const buffered = single.exact && single.recalled && !single.live && !passedBothTurns(one, single)
  let refused = true
  if (site === 'doubao') {
    delete window[scope.key]
    mode = 'error'
    const args = { turn: 1, prompt: 'test' }
    await call('fill', args)
    await call('send', args)
    const s = await call('poll')
    refused = s.failure === 'rate_limit' && s.http === 200 && !s.done
  }
  delete window[scope.key]
  delete window.aiAskTrial
  const passed = Boolean(first && second && blind && old.finished && reset && buffered && refused)
  await report({ site, fixture: true, first, second, blind, reset, buffered, refused: site === 'doubao' ? refused : undefined, passed })
  return passed
}
