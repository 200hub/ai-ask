import type { PluginListenerHandle } from '@capacitor/core'
import { registerPlugin } from '@capacitor/core'

/** 独立网页视图的位置按宿主可视宽度换算。 @example ModelPage.hide() */
export const ModelPage = registerPlugin<{
  addListener: (event: 'loadFailed', handle: (event: { url: string }) => void) => Promise<PluginListenerHandle>
  show: (options: { url: string, left: number, top: number, width: number, height: number, viewport: number }) => Promise<void>
  hide: () => Promise<void>
  back: () => Promise<{ handled: boolean }>
}>('ModelPage')
