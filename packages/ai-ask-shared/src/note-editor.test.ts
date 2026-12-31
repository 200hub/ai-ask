import { describe, expect, it } from 'vitest'
import { titlePrefix, withTitlePrefix } from './note-editor'

describe('知识库首行显示', () => {
  it.each(['# 会议\n\n', '会议\r\n', '\uFEFF\r\n  #  会议  ##\r\n \r\n', '会议\n====\n\n'])('原样保留前缀 %j', (prefix) => {
    const raw = `${prefix}## 今天\n正文`
    expect(titlePrefix(raw, '会议')).toBe(prefix)
    expect(titlePrefix(raw, '例会')).toBe('')
    expect(withTitlePrefix(prefix, '新正文')).toBe(`${prefix}新正文`)
  })

  it.each(['## 会议', '会议纪要', '    会议', '> 会议', '会议\n---\n', '引言\n# 会议', '```\n会议\n```'])('不折叠其他内容 %j', (text) => {
    expect(titlePrefix(text, '会议')).toBe('')
  })

  it('只有标题时允许从空白位置开始编辑', () => {
    expect(withTitlePrefix(titlePrefix('# 会议', '会议'), '')).toBe('# 会议')
    expect(withTitlePrefix('# 会议', '正文')).toBe('# 会议\n\n正文')
  })
})
