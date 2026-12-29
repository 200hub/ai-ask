import type { SyncedNoteRow } from 'ai-ask-contract'
import type { DesktopNoteTodo } from './todo'
import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
import { parseDesktopNoteTodos, serializeDesktopNoteTodos } from './todo'

const overlap = Symbol('overlapping changes')

function field<T>(base: T, local: T, remote: T): T {
  if (local === base || local === remote)
    return remote
  if (remote === base)
    return local
  throw overlap
}

function mergeTask(base: DesktopNoteTodo, local: DesktopNoteTodo, remote: DesktopNoteTodo): DesktopNoteTodo {
  return {
    text: field(base.text, local.text, remote.text),
    completed: field(base.completed, local.completed, remote.completed),
    priority: field(base.priority, local.priority, remote.priority),
    deadline: field(base.deadline, local.deadline, remote.deadline),
    depth: field(base.depth, local.depth, remote.depth),
  }
}

function taskKeys(items: DesktopNoteTodo[]): string[] {
  const parents: string[] = []
  return items.map((item) => {
    parents.length = item.depth ?? 0
    parents.push(item.text)
    return JSON.stringify(parents)
  })
}

function checkedTasks(content: string) {
  const tasks = parseDesktopNoteTodos(content)
  if (serializeDesktopNoteTodos(tasks) !== content)
    throw overlap
  return tasks
}

/** 旧待办没有永久 ID。只在任务位置或父子路径能明确对应时合并，否则保留完整副本。 */
function mergeTodo(baseText: string, localText: string, remoteText: string): string {
  const [base, local, remote] = [baseText, localText, remoteText].map(checkedTasks)
  const [bk, lk, rk] = [base, local, remote].map(taskKeys)
  if ([bk, lk, rk].some(keys => new Set(keys).size !== keys.length))
    throw overlap
  const baseIndex = new Map(bk.map((key, index) => [key, index]))
  const aligns = (keys: string[], items: DesktopNoteTodo[]) => keys.length === base.length
    && keys.every((key, i) => (baseIndex.get(key) ?? i) === i && items[i].depth === base[i].depth)
  if (aligns(lk, local) && aligns(rk, remote))
    return serializeDesktopNoteTodos(base.map((task, i) => mergeTask(task, local[i], remote[i])))

  const left = new Map(lk.map((k, i) => [k, local[i]]))
  const right = new Map(rk.map((k, i) => [k, remote[i]]))
  const additionsOnBothSides = lk.some(k => !baseIndex.has(k)) && rk.some(k => !baseIndex.has(k))
  const tasks = new Map<string, DesktopNoteTodo>()
  for (const [key, index] of baseIndex) {
    const l = left.get(key)
    const r = right.get(key)
    if (l && r)
      tasks.set(key, mergeTask(base[index], l, r))
    else if ((l || r) && JSON.stringify(l ?? r) !== JSON.stringify(base[index]))
      throw overlap
    else if (!l && !r && additionsOnBothSides)
      throw overlap
  }
  const retained = (keys: string[]) => keys.filter(key => tasks.has(key))
  const originalOrder = retained(bk)
  const localOrder = retained(lk)
  const remoteOrder = retained(rk)
  const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((key, i) => key === b[i])
  if (!sameOrder(localOrder, originalOrder) && !sameOrder(remoteOrder, originalOrder) && !sameOrder(localOrder, remoteOrder))
    throw overlap
  const order = sameOrder(remoteOrder, originalOrder) ? localOrder : remoteOrder
  const additions = new Map<string | null, Set<string>>()
  function collect(keys: string[], branch: Map<string, DesktopNoteTodo>) {
    let anchor: string | null = null
    for (const key of [...keys].reverse()) {
      if (baseIndex.has(key)) {
        if (tasks.has(key))
          anchor = key
        continue
      }
      const group = additions.get(anchor) ?? new Set<string>()
      const existing = tasks.get(key)
      const task = branch.get(key)!
      if (existing && (!group.has(key) || JSON.stringify(existing) !== JSON.stringify(task)))
        throw overlap
      group.add(key)
      additions.set(anchor, group)
      tasks.set(key, task)
    }
  }
  collect(lk, left)
  collect(rk, right)
  const keys = [...order, null].flatMap(anchor => [...(additions.get(anchor) ?? [])].reverse().concat(anchor === null ? [] : [anchor]))
  const result = keys.map(key => tasks.get(key)!)
  if (!taskKeys(result).every((key, i) => key === keys[i]))
    throw overlap
  return serializeDesktopNoteTodos(result)
}

const kind = (row: SyncedNoteRow) => row.bounds.kind ?? 'markdown'
const visible = (row: SyncedNoteRow) => row.bounds.visible ?? true

export function sameNoteValues(left: SyncedNoteRow, right: SyncedNoteRow): boolean {
  return left.content === right.content && left.title === right.title && left.color === right.color
    && kind(left) === kind(right) && visible(left) === visible(right) && (left.deleted_at === null) === (right.deleted_at === null)
}

/** 仅合并两侧各自改动的一段互不重叠的行。重叠、多义插入和超长文档交给冲突副本。 */
function mergeMarkdown(base: string, local: string, remote: string) {
  if (base.length + local.length + remote.length > 600_000)
    throw overlap
  const lines = base.split('\n')
  function edit(text: string) {
    const next = text.split('\n')
    let start = 0
    let tail = 0
    const end = Math.min(lines.length, next.length)
    while (start < end && lines[start] === next[start])
      start++
    while (tail < end - start && lines[lines.length - tail - 1] === next[next.length - tail - 1])
      tail++
    return { start, end: lines.length - tail, insert: next.slice(start, next.length - tail) }
  }
  const [a, b] = [edit(local), edit(remote)].sort((l, r) => l.start - r.start)
  if (a.start === b.start || a.end > b.start)
    throw overlap
  return lines.slice(0, a.start).concat(a.insert, lines.slice(a.end, b.start), b.insert, lines.slice(b.end)).join('\n')
}

export function mergeNoteFields(base: SyncedNoteRow, local: SyncedNoteRow, remote: SyncedNoteRow): SyncedNoteRow | undefined {
  try {
    const mergedKind = field(kind(base), kind(local), kind(remote))
    if ((kind(base) !== kind(local) && base.content !== remote.content) || (kind(base) !== kind(remote) && base.content !== local.content))
      throw overlap
    const bothEditedContent = local.content !== remote.content && base.content !== local.content && base.content !== remote.content
    const combine = mergedKind === 'todo' ? mergeTodo : mergeMarkdown
    const content = bothEditedContent
      ? combine(base.content, local.content, remote.content)
      : field(base.content, local.content, remote.content)
    if (content.length > NOTE_SYNC_LIMITS.MAX_CONTENT_LENGTH)
      throw overlap
    return {
      ...remote,
      title: field(base.title, local.title, remote.title),
      color: field(base.color, local.color, remote.color),
      bounds: { visible: field(visible(base), visible(local), visible(remote)), ...(mergedKind === 'todo' ? { kind: mergedKind } : {}) },
      content,
    }
  }
  catch (error) {
    if (error !== overlap)
      throw error
  }
}
