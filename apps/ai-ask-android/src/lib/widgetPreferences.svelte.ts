import type { WidgetStyle } from './widgetStyle'
import { SvelteMap } from 'svelte/reactivity'
import { readWidgetStyle } from './widgetStyle'

// 展示偏好只保存在本机，应用切换页面后仍需按相同设置发布组件。
class WidgetPreferences {
  hideCompleted = $state(localStorage.getItem('hideCompleted') === 'true')
  readonly styles = new SvelteMap<string, WidgetStyle>()

  constructor() {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('transparentWidget.')) {
        const id = key.slice('transparentWidget.'.length)
        this.styles.set(id, readWidgetStyle(localStorage.getItem(`widgetStyle.${id}`)))
      }
    }
  }

  updateStyle(id: string, changes: Partial<WidgetStyle>) {
    const current = this.styles.get(id)
    if (!current)
      return
    const style = { ...current, ...changes }
    localStorage.setItem(`widgetStyle.${id}`, JSON.stringify(style))
    this.styles.set(id, style)
  }

  setHideCompleted(enabled: boolean) {
    localStorage.setItem('hideCompleted', String(enabled))
    this.hideCompleted = enabled
  }

  setTransparent(id: string, enabled: boolean) {
    const key = `transparentWidget.${id}`
    if (enabled) {
      localStorage.setItem(key, '1')
      this.styles.set(id, readWidgetStyle(localStorage.getItem(`widgetStyle.${id}`)))
    }
    else {
      localStorage.removeItem(key)
      this.styles.delete(id)
    }
  }
}

export const widgetPreferences = new WidgetPreferences()
