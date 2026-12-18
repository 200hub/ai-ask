import type { DesktopNote } from '../types/desktop-note'
import { describe, expect, it } from 'vitest'
import { focusCandidates, normalizeDisplay, transparency } from '../utils/todo-focus'

const today = Date.UTC(2026, 11, 18) / 86400000
const note: DesktopNote = {
  id: 'work',
  kind: 'todo',
  title: '',
  color: 'sky',
  visible: true,
  bounds: { x: 0, y: 0, width: 320, height: 280 },
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  sync: { dirty: false, lastSyncedAt: null },
  content: [
    '- [x] Parent',
    '  - [ ] Child',
    '    <!-- ai-ask:todo {"deadline":"2026-12-19"} -->',
    '- [ ] High',
    '  <!-- ai-ask:todo {"priority":"high"} -->',
    '- [ ] Both',
    '  <!-- ai-ask:todo {"priority":"high","deadline":"2026-12-18"} -->',
    '- [ ] Past',
    '  <!-- ai-ask:todo {"deadline":"2026-12-17"} -->',
    '- [ ] Later',
    '  <!-- ai-ask:todo {"deadline":"2026-12-20"} -->',
  ].join('\n'),
}
describe('desktop focus', () => {
  it('keeps task identity within a snapshot and orders each matching row once', () => {
    const prefs = normalizeDisplay({ enabled: true })
    const tasks = focusCandidates([note], null, prefs, today)
    expect(tasks.map(t => t.index)).toEqual([4, 3, 1, 2])
    expect(tasks[1]).toMatchObject({ text: 'Both', high: true, days: 0, noteId: 'work', updatedAt: 1 })
    expect(focusCandidates([note], null, { ...prefs, high: false, overdue: false, days: 0 }, today).map(t => t.index)).toEqual([3])
    expect(focusCandidates([note], null, { ...prefs, days: -1, overdue: false }, today).map(t => t.index)).toEqual([3, 2])
    expect(focusCandidates([note], null, prefs, today + 1).map(t => t.index)).toEqual([4, 3, 1, 5, 2])
  })
  it('isolates accounts, hidden, excluded, deleted and plain notes', () => {
    const prefs = normalizeDisplay({ enabled: true })
    const owned = { ...note, sync: { ...note.sync, ownerId: 'server#A' } }
    expect(focusCandidates([owned], 'server#A', prefs, today)).toHaveLength(4)
    expect(focusCandidates([owned], 'server#B', prefs, today)).toEqual([])
    expect(focusCandidates([owned], null, prefs, today)).toEqual([])
    expect(focusCandidates([note], 'server#A', prefs, today)).toEqual([])
    expect(focusCandidates([note], null, { ...prefs, excluded: ['work'] }, today)).toEqual([])
    for (const patch of [{ visible: false }, { deletedAt: 2 }, { kind: undefined }])
      expect(focusCandidates([{ ...note, ...patch }], null, prefs, today)).toEqual([])
  })
  it('defaults to off and opaque, rejects malformed preferences', () => {
    expect(normalizeDisplay({ enabled: 1, days: 8, paper: 99, background: 'url(test)', offset: -1, excluded: ['a', 4] }))
      .toMatchObject({ enabled: false, days: 1, paper: 0, background: 'auto', offset: 50, excluded: ['a'] })
    expect(transparency(0)).toBe(0)
    expect(transparency(-2)).toBeNull()
    expect(transparency(60)).toBe(60)
    expect(focusCandidates([note], null, normalizeDisplay(null), today)).toEqual([])
  })
})
