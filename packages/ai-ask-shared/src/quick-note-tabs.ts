/** 快速记共用便签正文，只在设备上保存页签标识和光标位置。 */
export interface QuickNote {
  id: string
  title: string
  content: string
}

export interface QuickTabs {
  ids: string[]
  active: string
  offsets: Record<string, number>
}

/** 新建条目取首行作标题。用户起过的标题不随正文更新。 @example quickTitle('# 会议') */
export function quickTitle(content: string, previous?: QuickNote) {
  const firstLine = (text: string) => Array.from(text.trimStart().slice(0, 256).split(/\r?\n/, 1)[0].replace(/^(?:#{1,6}|[\-*+>]|\d+[.)])\s+/, '').replace(/^\[[ x]\]\s+/i, '').replace(/(\*\*|__|~~|[`*_])(.+?)\1/g, '$2').trim()).slice(0, 60).join('')
  if (previous?.title.trim() && previous.title.trim() !== firstLine(previous.content))
    return previous.title.trim()
  return firstLine(content)
}

/** 只恢复当前账号尚未删除的普通便签。@example restoreTabs(notes, localPreferences) */
export function restoreTabs(notes: QuickNote[], saved: unknown): QuickTabs {
  const value = saved as Partial<QuickTabs> | null
  const allowed = new Set(notes.map(note => note.id))
  const ids = Array.isArray(value?.ids) ? [...new Set(value.ids.filter(id => allowed.has(id)))] : []
  if (!ids.length && notes.length && !Array.isArray(value?.ids))
    ids.push(notes[0].id)
  const active = value?.active && ids.includes(value.active) ? value.active : ids.at(-1) ?? ''
  const offsets = Object.fromEntries(ids.map((id) => {
    const offset = value?.offsets?.[id]
    return [id, typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 ? offset : 0]
  }))
  return { ids, active, offsets }
}
