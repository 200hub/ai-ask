import { BUILT_IN_AI_PLATFORMS } from 'ai-ask-shared/platforms'
import { expect, it } from 'vitest'
import { modelOrder, recentModels, toggleContent } from '../src/lib/home'
import { saveLocalNote } from '../src/lib/library'

const todo = saveLocalNote({
  kind: 'todo',
  title: '出发',
  color: 'mint',
  content: '- [x] 打包\r\n  - [ ] 雨伞\r\n    <!-- ai-ask:todo {"priority":"high","deadline":"2027-01-01"} -->\r\n备注',
}, 'private-id')
const ordinary = saveLocalNote({ kind: 'markdown', title: '车次', color: 'sky', content: '## 北京站\n**上午**' }, 'private-id')

it('selects the most recently used enabled model without touching the synced order', () => {
  const [a, b, c] = BUILT_IN_AI_PLATFORMS
  const catalog = [c, { ...b, enabled: false }, a]
  expect(modelOrder(catalog, []).map(x => x.id)).toEqual([a.id, c.id])
  const recent = recentModels(JSON.stringify([b.id, 'gone', a.id, c.id, 3]), c.id)
  expect(recent).toEqual([c.id, b.id, 'gone', a.id])
  expect(modelOrder(catalog, recent).map(x => x.id)).toEqual([c.id, a.id])
  expect(catalog.map(x => x.id)).toEqual([c.id, b.id, a.id])
  expect(recentModels('bad')).toEqual([])
  expect(modelOrder([], recent)).toEqual([])
})

it('changes just the chosen checkbox, preserving desktop formatting, metadata and other text', () => {
  expect(toggleContent(todo, 1)).toBe(todo.content.replace('[ ]', '[x]'))
  expect(toggleContent(todo, 0)).toBe(todo.content.replace('[x]', '[ ]'))
  expect(() => toggleContent(todo, 2)).toThrow()
  expect(() => toggleContent(ordinary, 0)).toThrow()
})
