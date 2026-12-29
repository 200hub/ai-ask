import type { THEMES } from '@h-ai/ui/theme'
import { ui } from '@h-ai/ui/theme'

export type ThemeMode = 'system' | typeof THEMES[number]['id']

export function themeMode(value: unknown): ThemeMode {
  return typeof value === 'string' && ui.getThemeInfo(value) ? value : 'system'
}

/** 统一所有窗口的明暗模式。存储由桌面 Store 或移动端 Preferences 管理。 */
export function applyAppearance(value: string, systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches) {
  const root = document.documentElement
  const info = ui.getThemeInfo(value)
  const dark = info?.dark ?? systemDark
  root.classList.toggle('dark', dark)
  if (info) {
    ui.applyTheme(info.id, false)
    root.style.setProperty('--ask-theme-paper', info.bgColor)
    root.style.setProperty('--ask-theme-brand', info.primaryColor)
  }
  else {
    root.removeAttribute('data-theme')
    root.style.removeProperty('color-scheme')
    root.style.removeProperty('--ask-theme-paper')
    root.style.removeProperty('--ask-theme-brand')
  }
  return dark
}
