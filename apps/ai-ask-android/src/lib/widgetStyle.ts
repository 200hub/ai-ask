export const inks = {
  white: '#ffffff',
  black: '#101828',
  yellow: '#ffe480',
  mint: '#94f8cd',
  blue: '#a6dcff',
  pink: '#ffc2d6',
} as const

export const borders = ['none', 'black', 'white'] as const
export const outlines = ['auto', ...borders] as const

export interface WidgetStyle {
  ink: keyof typeof inks
  outline: typeof outlines[number]
  border: typeof borders[number]
}

/** 兼容只有透明开关、还没有文字设置的旧组件。 */
export function readWidgetStyle(raw: string | null): WidgetStyle {
  let value: Partial<WidgetStyle> = {}
  try {
    value = JSON.parse(raw ?? '{}') ?? {}
  }
  catch {
    // 损坏的外观设置不应阻止读取便签。
  }
  return {
    ink: typeof value.ink === 'string' && Object.hasOwn(inks, value.ink) ? value.ink : 'white',
    outline: value.outline && outlines.includes(value.outline) ? value.outline : 'auto',
    border: value.border && borders.includes(value.border) ? value.border : 'none',
  }
}

/** 预览和系统组件使用同一组颜色。 */
export function resolveWidgetStyle(style: WidgetStyle) {
  const contrast = style.ink === 'black' ? 'white' : 'black'
  return {
    ink: inks[style.ink],
    outline: style.outline === 'auto' ? contrast : style.outline,
    border: style.border,
  }
}
