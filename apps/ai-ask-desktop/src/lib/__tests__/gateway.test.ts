import { describe, expect, it } from 'vitest'
import { createParser } from '../gateway/parser.js'
import { planTurn } from '../gateway/turn'

function parse(model: string, data: string) {
  const deltas: string[] = []
  const parser = createParser(model, (delta: string) => deltas.push(delta))
  for (let i = 0; i < data.length; i += 7)
    parser.push(data.slice(i, i + 7))
  parser.finish()
  return deltas
}

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
const block = (text: string) => ({ content: { text_block: { text } } })
const patch = (value: unknown) => frame('STREAM_CHUNK', { patch_op: [{ patch_value: value }] })
const snapshot = (content: string) => frame('message', { data: { messages: [{ mime_type: 'multi_load/iframe', content }] } })

describe('website response boundaries', () => {
  it('keeps every displayed digit, including repeats, without the parallel speech stream', () => {
    const data = [
      frame('STREAM_MSG_NOTIFY', { content: { content_block: [block('6')] } }),
      patch({ content_block: [block('8')] }),
      patch({ tts_content: '8' }),
      ...[...'820033'].flatMap(text => [frame('CHUNK_DELTA', { text }), patch({ tts_content: text })]),
      frame('SSE_REPLY_END', { answer_finish_attr: {} }),
    ].join('')
    expect(parse('doubao', data)).toEqual([...'68820033'])
    expect(parse('doubao', patch({ tts_content: '语音专用' }))).toEqual([])
  })

  it('does not expose inline actions even when the marker spans multiple snapshots', () => {
    const lead = '摄影笔记\n\n---\n分隔线是正文。'
    const full = `${lead}\n\n---\n想继续吗？\n[[inline_action_reply_1]]`
    const stream = [lead, full.slice(0, -13), full.slice(0, -3), full].map(snapshot).join('')
    const output = parse('qianwen', stream)
    expect(output.join('')).toBe(lead)
    expect(output[0]).toContain('摄影笔记')
    expect(parse('qianwen', snapshot('保留 [[普通链接]]，以及相同的字字。')).join('')).toBe('保留 [[普通链接]]，以及相同的字字。')
  })

  it.each([
    '\n\n[(doc_common_card_1)]',
    '\n\n[(doc_common_card_1)]\n\n---\n需要整理这12条笔记吗？\n[[inline_action_reply_1]]',
    '\n\n[(doc_common_card_1)]\n\n---\n想继续吗？\n[[inline_action_reply_1]]\n[[inline_action_reply_2]]',
    '\n\n[(doc_common_card_123)]\n[[inline_action_reply_1]]',
    '\n\n---\n继续生成？\n[[inline_action_reply_3]]\n[(doc_common_card_2)]',
  ])('never emits a partial Qianwen card at any snapshot boundary, case %#', (suffix) => {
    const body = '第12条：请复盘。\n\n完毕'
    const text = body + suffix
    const input = Array.from(text, (_, i) => snapshot(text.slice(0, i + 1))).join('')
    expect(parse('qianwen', input).join('')).toBe(body)
    expect(parse('qianwen', snapshot(text)).join('')).toBe(body)
  })

  it('keeps literal links, code and ordinary parenthesized Markdown', () => {
    const text = '示例 [(doc_common_card_1)](notes.md) 与 [(注释)]'
    const input = Array.from(text, (_, i) => snapshot(text.slice(0, i + 1))).join('')
    expect(parse('qianwen', input).join('')).toBe(text)
  })

  it('ignores stale cumulative frames and keeps controls out of the visible text', () => {
    const progress = frame('message', { data: { messages: [{ mime_type: 'bar/iframe', content: 'progress' }] } })
    expect(parse('qianwen', progress + snapshot('答复') + snapshot('答') + snapshot('答复完毕')).join('')).toBe('答复完毕')
  })

  it('parses a single JSON reply and propagates provider rejections outside SSE', () => {
    expect(parse('qianwen', JSON.stringify({ data: { messages: [{ content: '收到' }] } }))).toEqual(['收到'])
    expect(() => parse('qianwen', '{"error_code":"401","error_msg":"请先登录"}')).toThrow('login')
    expect(() => parse('qianwen', '{"error_code":100,"error_msg":"请完成验证"}')).toThrow('challenge')
    expect(() => parse('qianwen', '{"code":429,"message":"请求太频繁"}')).toThrow('limit')
  })

  it('recognizes a verification response without following a returned URL', () => {
    const ret = JSON.stringify({ ret: ['FAIL_SYS_USER_VALIDATE'], data: { url: 'https://example.invalid/' } })
    expect(() => parse('qianwen', ret)).toThrow('challenge')
    expect(() => parse('qianwen', '{"ret":["FAIL_SYS_SESSION_EXPIRED"],"data":{}}')).toThrow('login')
    expect(() => parse('qianwen', '{"ret":["FAIL_SYS_TRAFFIC_LIMIT"]}')).toThrow('limit')
  })

  it('does not finish a truncated native stream or overwrite emitted text', () => {
    expect(() => parse('qianwen', snapshot('甲') + snapshot('乙'))).toThrow('interrupted')
    expect(() => parse('doubao', frame('SSE_ACK', {}) + frame('CHUNK_DELTA', { text: '半句' }))).toThrow('interrupted')
    expect(() => parse('qianwen', frame('message', { data: { messages: [{ mime_type: 'signal/post' }] } }) + snapshot('半句'))).toThrow('interrupted')
  })

  it('preserves a normal separator and markdown, and removes only trailing site controls', () => {
    const body = '甲\n\n---\n乙\n\n丙\n\n[链接](https://example.org)'
    const input = Array.from(body, (_, i) => snapshot(body.slice(0, i + 1))).join('')
    expect(parse('qianwen', input).join('')).toBe(body)
    expect(parse('qianwen', snapshot('文末\n[[inline_action_reply_12]]')).join('')).toBe('文末')
    expect(parse('doubao', frame('STREAM_CHUNK', { patch_op: [{ patch_value: { content_block: block('正文') } }] }))).toEqual(['正文'])
  })
})

describe('web model streams', () => {
  it('accepts compact SSE terminators, CR lines and string success codes', () => {
    for (const newline of ['\r', '\n', '\r\n']) {
      const events = ['data:{"v":"甲","error_code":"0"}', '', 'data: {"v":"乙"}', '', 'data:[DONE]', '']
      expect(parse('deepseek', events.join(newline))).toEqual(['甲', '乙'])
    }
    expect(() => parse('deepseek', 'event: error\ndata: {"message":"failure"}\n\n')).toThrow('provider')
  })
  it('keeps only answer fragments and ignores status changes', () => {
    const chunks = [
      { v: { response: { fragments: [{ type: 'THINK', content: 'hidden' }] } } },
      { p: 'response/fragments/-1/content', v: 'more hidden' },
      { v: 'hidden too' },
      { p: 'response/fragments', o: 'APPEND', v: [{ type: 'RESPONSE', content: '早' }] },
      { v: '上好🌷' },
      { p: 'response/status', v: 'FINISHED' },
    ]
    expect(parse('deepseek', chunks.map(x => `data: ${JSON.stringify(x)}\r\n\r\n`).join(''))).toEqual(['早', '上好🌷'])
  })
  it('omits trailing session title events and split reasoning tags', () => {
    const data = 'data: {"v":"<thi"}\n\ndata: {"v":"nk>reason</think>正文"}\n\nevent: title\ndata: {"v":"标题"}\n\n'
    expect(parse('deepseek', data)).toEqual(['正文'])
  })
  it('handles cumulative China site messages and duplicate final', () => {
    const data = ['春', '春天', '春天'].map(content => `data: ${JSON.stringify({ data: { messages: [{ content }] } })}\n\n`).join('')
    expect(parse('qianwen', data)).toEqual(['春', '天'])
  })
  it('handles Doubao and rejects business errors in HTTP 200', () => {
    expect(parse('doubao', 'event: CHUNK_DELTA\ndata: {"text":"答复"}\n\n')).toEqual(['答复'])
    expect(() => parse('doubao', 'event: STREAM_ERROR\ndata: {"error_code":710022002}\n\n')).toThrow('limit')
  })
})

describe('session matching', () => {
  const first = { role: 'user', content: 'first' } as const
  const answer = { role: 'assistant', content: 'reply' } as const
  const second = { role: 'user', content: 'second' } as const
  it('continues only on full prefix match', () => {
    expect(planTurn([first, answer, second], [first, answer])).toEqual({ resume: true, prompt: 'second' })
    const fresh = planTurn([first, answer, second], [second, answer])
    expect(fresh.resume).toBe(false)
    expect(fresh.prompt).toContain('first')
    expect(fresh.prompt).toContain('reply')
    expect(planTurn([first], [first, answer])).toEqual({ resume: false, prompt: 'first' })
  })
})
