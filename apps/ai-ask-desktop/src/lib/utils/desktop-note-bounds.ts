import type { DesktopNoteBounds, DesktopNoteGeometry } from '$lib/types/desktop-note'

import { DESKTOP_NOTES } from '$lib/utils/constants'

export function createDefaultDesktopNoteBounds(index = 0): DesktopNoteBounds {
  return {
    x: DESKTOP_NOTES.DEFAULT_OFFSET_X + index * DESKTOP_NOTES.DEFAULT_OFFSET_STEP,
    y: DESKTOP_NOTES.DEFAULT_OFFSET_Y + index * DESKTOP_NOTES.DEFAULT_OFFSET_STEP,
    width: DESKTOP_NOTES.DEFAULT_WIDTH,
    height: DESKTOP_NOTES.DEFAULT_HEIGHT,
  }
}

export function isDesktopNotePositionSane(x: number, y: number, monitor?: string): boolean {
  return Number.isFinite(x)
    && Number.isFinite(y)
    && (Boolean(monitor) || (
      Math.abs(x) <= DESKTOP_NOTES.POSITION_SANITY_LIMIT_X
      && Math.abs(y) <= DESKTOP_NOTES.POSITION_SANITY_LIMIT_Y
    ))
}

export function isDesktopNoteBoundsUsable(bounds: Partial<DesktopNoteBounds> | null | undefined): bounds is DesktopNoteBounds {
  if (!bounds) {
    return false
  }

  return (bounds.monitor === undefined || (typeof bounds.monitor === 'string' && bounds.monitor.length > 0))
    && typeof bounds.x === 'number' && typeof bounds.y === 'number'
    && isDesktopNotePositionSane(bounds.x, bounds.y, bounds.monitor)
    && typeof bounds.width === 'number' && Number.isFinite(bounds.width)
    && typeof bounds.height === 'number' && Number.isFinite(bounds.height)
    && bounds.width >= DESKTOP_NOTES.MIN_WIDTH
    && bounds.height >= DESKTOP_NOTES.MIN_HEIGHT
}

function normalizeMonitorBounds(value: unknown): Record<string, DesktopNoteGeometry> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const entries: [string, DesktopNoteGeometry][] = []
  for (const [monitor, geometry] of Object.entries(value)) {
    if (!monitor || !geometry || typeof geometry !== 'object') {
      continue
    }
    const { x, y, width, height } = geometry as Partial<DesktopNoteGeometry>
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
      && typeof width === 'number' && Number.isFinite(width) && width >= DESKTOP_NOTES.MIN_WIDTH
      && typeof height === 'number' && Number.isFinite(height) && height >= DESKTOP_NOTES.MIN_HEIGHT) {
      entries.push([monitor, { x, y, width, height }])
    }
  }
  return Object.fromEntries(entries)
}

export function desktopNoteBoundsEqual(first: DesktopNoteBounds, second: DesktopNoteBounds): boolean {
  const sameGeometry = (a: DesktopNoteGeometry, b: DesktopNoteGeometry) => (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  )
  if (!sameGeometry(first, second) || first.monitor !== second.monitor || first.preferredMonitor !== second.preferredMonitor) {
    return false
  }
  const firstEntries = Object.entries(first.monitorBounds ?? {})
  const secondBounds = second.monitorBounds ?? {}
  return firstEntries.length === Object.keys(secondBounds).length && firstEntries.every(([monitor, geometry]) => (
    Object.hasOwn(secondBounds, monitor) && sameGeometry(geometry, secondBounds[monitor])
  ))
}

/**
 * 归一化桌面便签 bounds。
 *
 * 只接受逻辑像素，未绑定显示器的便签以主屏工作区为基准。
 * @example normalizeDesktopNoteBounds({ x: 100, y: 100, width: 320, height: 280 })
 */
export function normalizeDesktopNoteBounds(
  value: unknown,
  fallback: DesktopNoteBounds = createDefaultDesktopNoteBounds(),
): DesktopNoteBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...fallback }
  }
  const candidate = value as Partial<DesktopNoteBounds>
  const { x = Number.NaN, y = Number.NaN, width = Number.NaN, height = Number.NaN } = candidate
  const monitor = typeof candidate.monitor === 'string' && candidate.monitor ? candidate.monitor : undefined
  const validPosition = isDesktopNotePositionSane(x, y, monitor)
  const normalizedMonitor = validPosition ? monitor : fallback.monitor
  const monitorBounds = normalizeMonitorBounds(candidate.monitorBounds)
  const preferredMonitor = typeof candidate.preferredMonitor === 'string' && candidate.preferredMonitor
    ? candidate.preferredMonitor
    : undefined

  return {
    x: validPosition ? (monitor ? x : Math.round(x)) : fallback.x,
    y: validPosition ? (monitor ? y : Math.round(y)) : fallback.y,
    width: Number.isFinite(width) ? Math.max(monitor ? width : Math.round(width), DESKTOP_NOTES.MIN_WIDTH) : fallback.width,
    height: Number.isFinite(height) ? Math.max(monitor ? height : Math.round(height), DESKTOP_NOTES.MIN_HEIGHT) : fallback.height,
    ...(normalizedMonitor ? { monitor: normalizedMonitor } : {}),
    ...(preferredMonitor ? { preferredMonitor } : {}),
    ...(Object.keys(monitorBounds).length ? { monitorBounds } : {}),
  }
}

/**
 * 独立缓存只接受有效矩形，避免无效记录覆盖便签本身的位置。
 * @example normalizeStoredDesktopNoteBounds({ x: null }) // null
 */
export function normalizeStoredDesktopNoteBounds(value: unknown): DesktopNoteBounds | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return null
  const candidate = value as Partial<DesktopNoteBounds>
  return isDesktopNoteBoundsUsable(candidate) ? normalizeDesktopNoteBounds(candidate) : null
}
