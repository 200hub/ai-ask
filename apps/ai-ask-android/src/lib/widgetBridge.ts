import type { Workspace } from './workspace.svelte'
import { capacitor } from '@h-ai/capacitor'
import { i18n, SUPPORTED_LOCALES } from 'ai-ask-shared/i18n'
import { getData } from './cloud'
import { notePreviews } from './home'
import { NoteWidgets, WorkspaceStorage } from './native'
import { deviceRevision } from './persistence'
import { widgetPreferences } from './widgetPreferences.svelte'

/** 主程序和组件任务窗使用同一份语言及展示偏好。 */
export async function loadLanguage() {
  const saved = getData(await capacitor.preferences.get('locale'))
  const locale = SUPPORTED_LOCALES.find(item => item.code === saved)?.code ?? i18n.detectLocale()
  await i18n.locale.set(locale)
  document.documentElement.lang = locale
}

export function publishWidgets(workspace: Workspace, force = false) {
  const notes = notePreviews(workspace.library.notes, widgetPreferences.hideCompleted, widgetPreferences.styles)
  return NoteWidgets.publish({ revision: deviceRevision(), owner: workspace.scope ?? '', notes, locale: i18n.locale.get(), force })
}

export function watchWorkspace(workspace: Workspace, failed: () => void) {
  const listener = WorkspaceStorage.addListener('changed', () => {
    void workspace.refreshFromDevice().catch(failed)
  })
  return () => {
    void listener.then(handle => handle.remove())
  }
}
