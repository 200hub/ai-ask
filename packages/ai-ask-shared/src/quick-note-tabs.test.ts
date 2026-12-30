import { expect, it } from 'vitest'
import { quickTitle, restoreTabs } from './quick-note-tabs'

const notes = [{ id: 'one', title: 'First', content: '# First' }, { id: 'two', title: '', content: 'Second' }]

it('restores the last active tab and only the current library offsets', () => {
  expect(restoreTabs(notes, { ids: ['two', 'unsafe', 'one', 'one'], active: 'two', offsets: { unsafe: 9, two: 2, one: -1 } })).toEqual({
    ids: ['two', 'one'],
    active: 'two',
    offsets: { two: 2, one: 0 },
  })
  expect(restoreTabs(notes, { ids: ['one', 'deleted'], active: 'deleted' }).active).toBe('one')
  expect(restoreTabs(notes, undefined)).toEqual({ ids: [], active: '', offsets: {} })
  expect(restoreTabs(notes, { ids: [] }).active).toBe('')
})

it('tracks the first Markdown line but keeps an explicitly named note', () => {
  expect(quickTitle('## Updated\nOther', notes[0])).toBe('Updated')
  expect(quickTitle('Another', { ...notes[0], title: 'Custom' })).toBe('Custom')
  expect(quickTitle('  # 新标题', { ...notes[0], title: '  ' })).toBe('新标题')
  const prefix = 'a'.repeat(59)
  expect(quickTitle(`${prefix}📔后文`)).toBe(`${prefix}📔`)
  expect(quickTitle('  \n  First\nSecond')).toBe('First')
  expect(quickTitle('# **会议记录** 和 *计划*')).toBe('会议记录 和 计划')
  expect(quickTitle('- [ ] 准备资料')).toBe('准备资料')
  expect(quickTitle('**进展**', { ...notes[0], title: '周报', content: '*进展*' })).toBe('周报')
})
