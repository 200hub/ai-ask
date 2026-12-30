import { BUILT_IN_AI_PLATFORMS } from 'ai-ask-shared/platforms'
import { expect, it } from 'vitest'
import { matchingNotes, modelOrder, notePreviews, recentModels, taskContent, toggleContent } from '../src/lib/home'
import { saveLocalNote } from '../src/lib/library'
import { readWidgetStyle, resolveWidgetStyle } from '../src/lib/widgetStyle'

const todo = saveLocalNote({
  kind: 'todo',
  title: '出发',
  color: 'mint',
  content: '- [x] 打包\r\n  - [ ] 雨伞\r\n    <!-- ai-ask:todo {"priority":"high","deadline":"2027-01-01"} -->\r\n备注',
}, 'private-id')
const ordinary = saveLocalNote({ kind: 'markdown', title: '车次', color: 'sky', content: '## 北京站\n**上午**' }, 'private-id')

it('searches beyond the first batch without matching hidden task metadata or changing order', () => {
  const rows = [...Array.from({ length: 1000 }, (_, i) => ({ ...ordinary, title: `Daily ${i}`, id: String(i) })), todo, ordinary]
  expect(matchingNotes(rows, '  ')).toBe(rows)
  expect(matchingNotes(rows, 'DAILY 999')).toEqual([rows[999]])
  expect(matchingNotes(rows, ' 车次 ')).toEqual([ordinary])
  expect(matchingNotes(rows, '雨伞')).toEqual([todo])
  expect(matchingNotes(rows, 'high')).toEqual([])
  expect(matchingNotes(rows, '上午').at(-1)).toBe(ordinary)
})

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

it('keeps a child attached to its parent under both sort modes and uses original indexes for edits', () => {
  const clean = { ...todo, content: todo.content.split('\r\n备注')[0] }
  const content = taskContent(clean, { action: 'add', text: '先办', priority: 'high', deadline: '2026-12-22' })
  const preview = notePreviews([{ ...todo, content }])[0]
  expect(preview.priority).toEqual([2, 0, 1])
  expect(preview.deadline).toEqual([2, 0, 1])
  const edited = taskContent({ ...todo, content }, { action: 'edit', index: 2, text: '先确认', priority: 'low', deadline: '2026-12-31' })
  expect(edited).toContain('- [ ] 先确认\n  <!-- ai-ask:todo {"priority":"low","deadline":"2026-12-31"} -->')
  expect(taskContent({ ...todo, content: edited }, { action: 'delete', index: 0 })).toBe('- [ ] 先确认\n<!-- ai-ask:todo {"priority":"low","deadline":"2026-12-31"} -->')
  expect(() => taskContent(clean, { action: 'add', text: '  ' })).toThrow()
  expect(() => taskContent(todo, { action: 'delete', index: 0 })).toThrow()
})

it('only sends live, bounded note previews to the launcher without any sync fields', () => {
  const previews = notePreviews([todo, ordinary, { ...todo, id: 'gone', deleted_at: 1 }])
  expect(previews).toHaveLength(2)
  expect(previews.find(row => row.id === todo.id)).toMatchObject({
    id: todo.id,
    version: todo.updated_at,
    title: '出发',
    kind: 'todo',
    color: 'mint',
    text: '☑ 打包\n  ☐ 雨伞',
    progress: '1/2',
    tasks: [{ text: '打包', completed: true }, { text: '雨伞', depth: 1, completed: false }],
  })
  expect(previews.find(row => row.id === ordinary.id)?.text).toBe('北京站\n上午')
  expect(JSON.stringify(previews)).not.toContain('private-id')
  expect(notePreviews([{ ...ordinary, content: '字'.repeat(10000) }])[0].text.length).toBeLessThan(1000)
})

it('keeps widget indices and progress when completed branches are hidden in every sort mode', () => {
  const note = { ...todo, title: '旅行', color: 'sky' as const, content: '- [x] 订票\n- [x] 行李\n  - [ ] 雨伞\n  - [x] 背包' }
  const [preview] = notePreviews([note], true, new Map([[note.id, readWidgetStyle(null)]]))
  expect(preview).toMatchObject({
    title: '旅行',
    color: 'sky',
    transparent: true,
    text: '☑ 行李\n  ☐ 雨伞',
    progress: '3/4',
    manual: [1, 2],
    priority: [1, 2],
    deadline: [1, 2],
  })
  expect(preview.tasks?.[2].text).toBe('雨伞')
  expect(notePreviews([note])[0]).toMatchObject({ transparent: false, manual: [0, 1, 2, 3] })
  expect(notePreviews([{ ...note, content: '- [x] 完成' }], true)[0].manual).toEqual([])
  expect(notePreviews([ordinary], true, new Map([[note.id, readWidgetStyle(null)]]))[0].transparent).toBe(false)
})

it('resolves contrasting outlines and isolates local widget styles', () => {
  const defaults = readWidgetStyle(null)
  expect(readWidgetStyle('bad')).toEqual(defaults)
  expect(readWidgetStyle('{"ink":"other","outline":"pink","border":5}')).toEqual(defaults)
  expect(resolveWidgetStyle(defaults)).toEqual({ ink: '#ffffff', outline: 'black', border: 'none' })
  const dark = readWidgetStyle('{"ink":"black","outline":"auto","border":"white"}')
  expect(resolveWidgetStyle(dark).outline).toBe('white')
  const preview = notePreviews([ordinary, todo], false, new Map([[ordinary.id, { ...dark, outline: 'none' }]]))
  expect(preview.find(row => row.id === ordinary.id)?.widgetStyle).toEqual({ ink: '#101828', outline: 'none', border: 'white' })
  expect(preview.find(row => row.id === todo.id)?.widgetStyle).toBeUndefined()
})

it('moves sibling subtrees without losing task dates or crossing parent boundaries', () => {
  const first = todo.content.split('\r\n备注')[0].replaceAll('\r\n', '\n')
  const note = { ...todo, content: `${first}\n- [ ] 车票` }
  const content = taskContent(note, { action: 'move', index: 0, direction: 'next' })
  expect(content).toBe(`- [ ] 车票\n${first}`)
  expect(taskContent({ ...note, content }, { action: 'move', index: 1, direction: 'previous' })).toBe(note.content)
  expect(() => taskContent(note, { action: 'move', index: 1, direction: 'next' })).toThrow()
})

it('inserts the next sibling after descendants without inheriting completion or metadata', () => {
  const first = todo.content.split('\r\n备注')[0].replaceAll('\r\n', '\n')
  const note = { ...todo, content: `${first}\n- [ ] 下一组` }
  expect(taskContent(note, { action: 'add', after: 0, text: '同级' })).toBe(`${first}\n- [ ] 同级\n- [ ] 下一组`)
  expect(taskContent(note, { action: 'add', after: 1, text: '同级' })).toBe(`${first}\n  - [ ] 同级\n- [ ] 下一组`)
  expect(() => taskContent(note, { action: 'add', after: 5, text: '同级' })).toThrow()
})

it('moves a branch to another parent, promotes it and rejects cyclic drops', () => {
  const note = { ...todo, content: '- [ ] A\n  - [ ] B\n    - [x] C\n- [ ] D' }
  const content = taskContent(note, { action: 'drop', index: 1, target: 3, placement: 'inside' })
  expect(content).toBe('- [ ] A\n- [ ] D\n  - [ ] B\n    - [x] C')
  expect(taskContent({ ...note, content }, { action: 'drop', index: 2, target: 1, placement: 'after' }))
    .toBe('- [ ] A\n- [ ] D\n- [ ] B\n  - [x] C')
  expect(() => taskContent(note, { action: 'drop', index: 0, target: 2, placement: 'inside' })).toThrow()
})
