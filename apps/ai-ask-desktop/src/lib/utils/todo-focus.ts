import type { DesktopNote } from '$lib/types/desktop-note'
import { parseDesktopNoteTodos, todoDeadlineStatus } from 'ai-ask-shared/todo'
import { TODO_FOCUS } from './constants'

export interface DisplayOptions {
  enabled: boolean
  paper: number
  high: boolean
  overdue: boolean
  days: number
  position: typeof TODO_FOCUS.POSITIONS[number]
  monitor: string
  offset: number
  background: typeof TODO_FOCUS.BACKGROUNDS[number]
  transparency: number
  pausedUntil: number
  excluded: string[]
}

export interface FocusCandidate {
  noteId: string
  updatedAt: number
  index: number
  text: string
  high: boolean
  days?: number
}

export interface FocusView {
  token: string
  text: string
  detail: string
  open: string
  next: string
  pause: string
  tone: 'high' | 'soon' | 'overdue'
  counter: string
  background: DisplayOptions['background']
  transparency: number
  theme: string
}

function bounded(value: unknown, max: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null
}

export function transparency(value: unknown) {
  return bounded(value, TODO_FOCUS.MAX_PAPER)
}

export function normalizeDisplay(raw: unknown): DisplayOptions {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return {
    enabled: value.enabled === true,
    paper: transparency(value.paper) ?? 0,
    high: value.high !== false,
    overdue: value.overdue !== false,
    days: TODO_FOCUS.DAYS.find(days => days === value.days) ?? 1,
    position: TODO_FOCUS.POSITIONS.find(position => position === value.position) ?? (typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'taskbar' : 'top'),
    monitor: typeof value.monitor === 'string' ? value.monitor : '',
    offset: bounded(value.offset, 100) ?? 50,
    background: TODO_FOCUS.BACKGROUNDS.find(color => color === value.background) ?? 'auto',
    transparency: bounded(value.transparency, TODO_FOCUS.MAX_BAR) ?? 10,
    pausedUntil: bounded(value.pausedUntil, Number.MAX_SAFE_INTEGER) ?? 0,
    excluded: Array.isArray(value.excluded) ? value.excluded.filter((id): id is string => typeof id === 'string') : [],
  }
}

/** 索引只用于当前版本内定位，不持久化，也不用于写回。 */
export function focusCandidates(notes: readonly DesktopNote[], owner: string | null, options: DisplayOptions, today: number): FocusCandidate[] {
  if (!options.enabled)
    return []
  const result: FocusCandidate[] = []
  const excluded = new Set(options.excluded)
  for (const note of notes) {
    if (note.kind !== 'todo' || !note.visible || note.deletedAt !== null || excluded.has(note.id) || (note.sync.ownerId ?? null) !== owner)
      continue
    for (const [index, task] of parseDesktopNoteTodos(note.content).entries()) {
      if (task.completed || !task.text.trim())
        continue
      const high = task.priority === 'high'
      const due = todoDeadlineStatus(task, today)
      const days = due?.key === 'overdue' ? -due.days : due?.days
      if ((options.high && high) || (days !== undefined && (days < 0 ? options.overdue : days <= options.days)))
        result.push({ noteId: note.id, updatedAt: note.updatedAt, index, text: task.text, high, days })
    }
  }
  return result.sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || Number(b.high) - Number(a.high))
}
