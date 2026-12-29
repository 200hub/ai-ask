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

describe('web model streams', () => {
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
