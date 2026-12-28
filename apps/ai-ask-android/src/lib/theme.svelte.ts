import type { ThemeMode } from 'ai-ask-shared/theme-picker'
import { capacitor } from '@h-ai/capacitor'
import { getData } from './cloud'

/** 与原生窗口共用 Capacitor Preferences，不随账号和便签同步。 */
class Appearance {
  theme = $state<ThemeMode>('system')
  private readonly media = window.matchMedia('(prefers-color-scheme: dark)')
  private systemDark = this.media.matches

  constructor() {
    // 部分 WebView 在宿主切换日夜模式时仍沿用启动时的媒体查询结果。
    window.addEventListener('ai-ask-appearance', (event) => {
      if ('dark' in event && typeof event.dark === 'boolean') {
        this.systemDark = event.dark
        this.apply()
      }
    })
    this.media.addEventListener('change', ({ matches }) => {
      this.systemDark = matches
      this.apply()
    })
    this.apply()
  }

  private apply() {
    const dark = this.theme === 'dark' || (this.theme === 'system' && this.systemDark)
    document.documentElement.classList.toggle('dark', dark)
  }

  async load() {
    const saved = await capacitor.preferences.get('theme')
    const value = saved.success ? saved.data : null
    this.theme = value === 'light' || value === 'dark' ? value : 'system'
    this.apply()
  }

  async set(theme: ThemeMode) {
    getData(await capacitor.preferences.set('theme', theme))
    this.theme = theme
    this.apply()
  }
}

export const appearance = new Appearance()
