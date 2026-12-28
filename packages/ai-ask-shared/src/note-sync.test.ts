import type { SyncedNoteRow } from 'ai-ask-contract'
import { expect, it } from 'vitest'
import { mergeNoteFields } from './note-merge'
import { synchronizeNoteRows } from './note-sync'

const base: SyncedNoteRow = {
  id: 'note',
  user_id: 'alice',
  title: '项目',
  content: '- [ ] 设计\n- [ ] 验收',
  color: 'mint',
  bounds: { kind: 'todo', visible: true },
  created_at: 1,
  updated_at: 10,
  deleted_at: null,
}

function replica(initial: SyncedNoteRow[], race?: SyncedNoteRow) {
  const stored = new Map(initial.map(row => [row.id, row]))
  return (local: SyncedNoteRow, original?: SyncedNoteRow) => synchronizeNoteRows(
    [{ row: local, base: original }],
    base.user_id,
    async () => [...stored.values()],
    async (writes) => {
      if (race) {
        stored.set(race.id, race)
        race = undefined
      }
      for (const { expected_updated_at: expected, ...row } of writes) {
        if ((stored.get(row.id)?.updated_at ?? null) === expected && stored.get(row.id)?.deleted_at == null)
          stored.set(row.id, row)
      }
      return [...stored.values()]
    },
    title => `冲突副本 · ${title}`,
  )
}

it('merges independent Todo items and metadata despite equal clocks and a write racing the initial read', async () => {
  const local = { ...base, color: 'sky' as const, updated_at: 11, content: '- [x] 设计\n- [ ] 验收' }
  const remote = { ...base, title: '新标题', updated_at: 11, content: '- [ ] 设计\n- [x] 验收' }
  const sync = replica([base], remote)
  const { rows } = await sync(local, base)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ color: 'sky', title: '新标题', content: '- [x] 设计\n- [x] 验收', updated_at: 12 })
})

it('keeps both conflicting edits, including legacy dirty notes, and reuses the copy after a lost acknowledgement', async () => {
  const local = { ...base, updated_at: 900, content: '- [ ] 本机版本' }
  const remote = { ...base, updated_at: 11, content: '- [ ] 远端版本' }
  const sync = replica([remote])
  const first = await sync(local, base)
  const retry = await sync(local)
  expect(first.rows).toEqual(retry.rows)
  expect(retry.rows).toHaveLength(2)
  expect(retry.rows[0]).toEqual(remote)
  expect(retry.rows[1]).toMatchObject({ user_id: 'alice', content: local.content, deleted_at: null })
})

it.each([null, 11])('keeps a conflicting Markdown draft off the desktop after another device edits or deletes it (%s)', async (deleted) => {
  const original = { ...base, content: '原稿', bounds: { visible: true } }
  const local = { ...original, updated_at: 12, content: '本机稿' }
  const remote = { ...original, updated_at: 11, content: '远端稿', deleted_at: deleted }
  const sync = replica([remote])
  const { rows } = await sync(local, original)
  expect(rows).toHaveLength(2)
  expect(rows[0]).toEqual(remote)
  expect(rows[1]).toMatchObject({ id: expect.stringMatching(/^conflict-/), content: '本机稿', bounds: { visible: false }, created_at: 12 })
  expect((await sync(local, original)).rows).toEqual(rows)
})

it.each([true, false])('keeps the edited content when a deletion races it (local deletion = %s)', async (localDeletes) => {
  const edit = { ...base, updated_at: 12, content: '- [x] 我已完成' }
  const deletion = { ...base, updated_at: 11, deleted_at: 11 }
  const sync = replica([localDeletes ? edit : deletion])
  const result = await sync(localDeletes ? deletion : edit, base)
  expect(result.rows.find(row => row.id === base.id)?.deleted_at).not.toBeNull()
  expect(result.rows.filter(row => row.deleted_at === null).map(row => row.content)).toEqual([edit.content])
})

it('combines independent additions and keeps their children attached to the correct parents', () => {
  const local = { ...base, content: `${base.content}\n- [ ] 手机\n  - [ ] 子任务` }
  const remote = { ...base, content: `${base.content}\n- [ ] 桌面\n  - [x] 子任务` }
  const merged = mergeNoteFields(base, local, remote)!.content
  expect(merged).toContain('- [ ] 手机\n  - [ ] 子任务')
  expect(merged).toContain('- [ ] 桌面\n  - [x] 子任务')
  expect(mergeNoteFields(base, local, { ...remote, content: merged })!.content).toBe(merged)
})

it('keeps both versions for conflicting renames, duplicate keys or noncanonical Todo content', () => {
  for (const original of ['- [ ] 一项', '- [ ] 重名\n- [ ] 重名', '用户手写说明\n- [ ] 任务']) {
    const note = { ...base, content: original }
    expect(mergeNoteFields(note, { ...note, content: `${original}甲` }, { ...note, content: `${original}乙` })).toBeUndefined()
  }
})

it('preserves both notes when the combined Todo exceeds the storage limit', () => {
  const text = '长'.repeat(500_000)
  const remote = { ...base, content: `${base.content}\n- [ ] 手机${text}` }
  const local = { ...base, content: `${base.content}\n- [ ] 桌面${text}` }
  expect(mergeNoteFields(base, local, remote)).toBeUndefined()
})

it('stops instead of clearing a draft when every guarded write races another device', async () => {
  let remote = base
  let attempts = 0
  await expect(synchronizeNoteRows(
    [{ row: { ...base, color: 'rose' }, base }],
    base.user_id,
    async () => [remote],
    async () => {
      attempts++
      remote = { ...remote, title: String(attempts), updated_at: remote.updated_at + 1 }
      return [remote]
    },
    title => title,
  )).rejects.toThrow(/still pending/)
  expect(attempts).toBe(4)
})
