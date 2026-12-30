import type { AIPlatform } from 'ai-ask-shared/platforms'
import type { DesktopNoteTodo, TodoPlacement } from 'ai-ask-shared/todo'
import type { LocalNote } from './library'
import type { WidgetStyle } from './widgetStyle'
import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
import { i18n } from 'ai-ask-shared/i18n'
import { getDesktopNoteTodoDepth, getDesktopNoteTodoSiblingIndex, getDesktopNoteTodoSubtreeEnd, getVisibleDesktopNoteTodos, moveDesktopNoteTodo, parseDesktopNoteTodos, removeDesktopNoteTodo, serializeDesktopNoteTodos } from 'ai-ask-shared/todo'
import { AppError } from './cloud'
import { resolveWidgetStyle } from './widgetStyle'

/** 在当前账号已排序的有效便签中查找。待办只匹配任务文字，分页在筛选之后。 */
export function matchingNotes(notes: LocalNote[], query: string) {
  const keyword = query.trim().toLocaleLowerCase()
  if (!keyword)
    return notes
  return notes.filter((note) => {
    if (note.title.toLocaleLowerCase().includes(keyword))
      return true
    if (note.bounds.kind === 'todo')
      return parseDesktopNoteTodos(note.content).some(task => task.text.toLocaleLowerCase().includes(keyword))
    return note.content.toLocaleLowerCase().includes(keyword)
  })
}

/**
 * 仅记录本机最近使用的平台编号，忽略损坏的偏好。
 * @param raw - 本机保存的 JSON
 * @param used - 本次点击的平台
 * @returns 从近到远、去重的编号
 * @example recentModels('[]', 'gemini')
 */
export function recentModels(raw: string | null, used?: string): string[] {
  let stored: unknown
  try {
    stored = JSON.parse(raw ?? '[]')
  }
  catch {
    stored = []
  }
  const ids = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  return [...new Set(used ? [used, ...ids] : ids)].slice(0, 100)
}

/**
 * 已用平台优先，剩余平台保持同步目录顺序。
 * @param platforms - 原始目录
 * @param recent - 本机最近记录
 * @returns 可直接访问的有序平台
 * @example modelOrder(platforms, ['gemini'])
 */
export function modelOrder(platforms: AIPlatform[], recent: string[]): AIPlatform[] {
  const rank = new Map(recent.map((id, index) => [id, index]))
  return platforms.filter(item => item.enabled).sort((a, b) =>
    (rank.get(a.id) ?? recent.length) - (rank.get(b.id) ?? recent.length) || a.sortOrder - b.sortOrder)
}

/**
 * 按共享解析器的任务顺序只改一个标记，保留桌面端的换行、元数据及未知行。
 * @param note - 用户看到的便签
 * @param index - 从零开始的任务序号
 * @returns 新正文
 * @throws 任务不存在时拒绝写入
 * @example toggleContent(note, 0)
 */
export function toggleContent(note: LocalNote, index: number): string {
  const task = note.bounds.kind === 'todo' && parseDesktopNoteTodos(note.content)[index]
  if (!task)
    throw new AppError('android.notes.changed')
  let current = 0
  return note.content.replace(/(^|\n)([ \t]*- \[)[ x](?=\] )/gi, (mark, start, prefix) =>
    current++ === index ? start + prefix + (task.completed ? ' ' : 'x') : mark)
}

/** 组件只操作便签内的任务，序号永远使用原始清单位置。 @example { action: 'delete', index: 0 } */
export type TaskChange
  = | { action: 'toggle', index: number }
    | { action: 'drop', index: number, target: number, placement: TodoPlacement }
    | { action: 'move', index: number, direction: 'previous' | 'next' }
    | { action: 'delete', index: number }
    | ({ action: 'add', after?: number } & Pick<DesktopNoteTodo, 'text' | 'priority' | 'deadline'>)
    | ({ action: 'edit', index: number } & Pick<DesktopNoteTodo, 'text' | 'priority' | 'deadline'>)

/**
 * 对一条任务应用修改。原有层级和元数据由共享格式负责，不覆盖不能无损读取的旧清单。
 * @param note - 当前便签
 * @param change - 用户确认的具体操作
 * @returns 修改后的便签内容
 * @throws 类型、任务、正文或容量不允许修改时拒绝写入
 * @example taskContent(note, { action: 'add', text: '取票' })
 */
export function taskContent(note: LocalNote, change: TaskChange): string {
  if (change.action === 'toggle')
    return toggleContent(note, change.index)
  const items = parseDesktopNoteTodos(note.content)
  if (note.bounds.kind !== 'todo' || (change.action !== 'add' && !items[change.index]))
    throw new AppError('android.notes.changed')
  if (serializeDesktopNoteTodos(items) !== note.content.replaceAll('\r\n', '\n').trimEnd())
    throw new AppError('android.notes.legacy')
  if (change.action === 'drop') {
    const indexed = items.map((item, id) => ({ ...item, id }))
    const moved = moveDesktopNoteTodo(indexed, change.index, change.target, change.placement)
    if (moved === indexed)
      throw new AppError('android.notes.changed')
    const content = serializeDesktopNoteTodos(moved)
    if (content.length > NOTE_SYNC_LIMITS.MAX_CONTENT_LENGTH)
      throw new AppError('android.notes.contentTooLong')
    return content
  }
  if (change.action === 'move') {
    const target = getDesktopNoteTodoSiblingIndex(items, change.index, change.direction)
    if (target === null)
      throw new AppError('android.notes.changed')
    return serializeDesktopNoteTodos(moveDesktopNoteTodo(items.map((item, id) => ({ ...item, id })), change.index, target, change.direction === 'previous' ? 'before' : 'after'))
  }
  if (change.action === 'delete')
    return serializeDesktopNoteTodos(removeDesktopNoteTodo(items, change.index))
  const text = change.text.trim().replace(/[\r\n]+/g, ' ')
  if (!text)
    throw new AppError('android.notes.required')
  const fields = { text, priority: change.priority, deadline: change.deadline }
  if (change.action === 'add') {
    const after = change.after
    if (after !== undefined && !items[after])
      throw new AppError('android.notes.changed')
    const depth = after === undefined ? 0 : getDesktopNoteTodoDepth(items[after])
    const position = after === undefined ? items.length : getDesktopNoteTodoSubtreeEnd(items, after)
    items.splice(position, 0, { ...fields, depth, completed: false })
  }
  else {
    items[change.index] = { ...items[change.index], ...fields }
  }
  const content = serializeDesktopNoteTodos(items)
  if (content.length > NOTE_SYNC_LIMITS.MAX_CONTENT_LENGTH)
    throw new AppError('android.notes.contentTooLong')
  return content
}

/**
 * 供手机卡片及桌面小组件使用的纯文本摘要，不加载图片。
 * @param content - 便签原文
 * @returns 有长度上限的预览
 * @example plainPreview('## 标题')
 */
export function plainPreview(content: string): string {
  return content.slice(0, 2048)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*|__|~~|\x60/g, '')
    .trim()
    .slice(0, 640)
}

/**
 * 只给启动器当前可见的摘要，排除墓碑、归属、共同版本与同步字段。
 * @param notes - 当前工作区便签
 * @param hideCompleted - 隐藏已完成分支，保留未完成项的祖先
 * @param styles - 本机启用透明背景的便签及文字设置
 * @returns 桌面组件选择器和预览共用的数据
 * @example notePreviews(workspace.library.notes)
 */
export function notePreviews(notes: LocalNote[], hideCompleted = false, styles?: ReadonlyMap<string, WidgetStyle>) {
  return notes.filter(note => note.deleted_at === null).sort((a, b) => b.updated_at - a.updated_at).map((note) => {
    const style = styles?.get(note.id)
    const kind = note.bounds.kind ?? 'markdown'
    const tasks = kind === 'todo' ? parseDesktopNoteTodos(note.content) : null
    // 排序和过滤只改变行索引，组件勾选和到期提醒仍使用完整任务数组。
    const manual = tasks && getVisibleDesktopNoteTodos(tasks, { sort: 'manual', hideCompleted })
    const text = manual
      ? manual.slice(0, 20).map(({ item }) => '  '.repeat(getDesktopNoteTodoDepth(item)) + (item.completed ? '☑ ' : '☐ ') + item.text.slice(0, 160)).join('\n').slice(0, 640)
      : plainPreview(note.content)
    return {
      id: note.id,
      version: note.updated_at,
      kind,
      title: note.title.slice(0, 120),
      color: note.color,
      transparent: Boolean(style),
      widgetStyle: style && resolveWidgetStyle(style),
      manual: manual?.map(row => row.index),
      text,
      progress: tasks ? [tasks.filter(item => item.completed).length, tasks.length].join('/') : '',
      tasks: tasks?.map(task => ({
        ...task,
        text: task.text.slice(0, 160),
        marker: task.priority && i18n.t(`desktopNotes.todo.priorities.${task.priority}`),
      })),
      priority: tasks && getVisibleDesktopNoteTodos(tasks, { sort: 'priority', hideCompleted }).map(row => row.index),
      deadline: tasks && getVisibleDesktopNoteTodos(tasks, { sort: 'deadline', hideCompleted }).map(row => row.index),
    }
  })
}
