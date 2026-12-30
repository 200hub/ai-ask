import type { DisplayOptions } from '$lib/utils/todo-focus'
import { i18n } from '$lib/i18n'
import { TODO_FOCUS } from '$lib/utils/constants'
import { logger } from '$lib/utils/logger'
import { initStore, watchStoreKey, withConfigWrite } from '$lib/utils/storage'
import { normalizeDisplay, transparency } from '$lib/utils/todo-focus'
import { appState } from './app.svelte'

/** 账号与便签分别使用独立键。主窗口写全局偏好，便签窗口只写自己的覆盖值。 */
export function displayKey(owner: string | null, noteId?: string) {
  return noteId === undefined
    ? TODO_FOCUS.SETTINGS_KEY + JSON.stringify(owner)
    : TODO_FOCUS.PAPER_KEY + JSON.stringify([owner, noteId])
}

export class LocalDisplay<T> {
  value: T
  ready = $state(false)
  failed = $state(false)
  private key = ''
  private generation = 0
  private revision = 0
  private committed: T
  private pending = Promise.resolve()
  private readonly normalize: (value: unknown) => T

  constructor(normalize: (value: unknown) => T) {
    this.normalize = normalize
    this.committed = normalize(null)
    this.value = $state.raw(normalize(null))
  }

  connect(key: string, observe = false) {
    const generation = ++this.generation
    this.key = key
    this.value = this.normalize(null)
    this.ready = false
    this.failed = false
    let unlisten: (() => void) | undefined
    const fail = (error: unknown) => {
      if (generation === this.generation) {
        this.failed = true
        logger.warn('Could not read local note display options', error)
      }
    }
    void initStore().then(async (store) => {
      const refresh = async () => {
        const revision = ++this.revision
        const value = await store.get(key)
        if (generation === this.generation && revision === this.revision) {
          this.committed = this.normalize(value)
          this.value = this.committed
          this.ready = true
        }
      }
      // 每个键只有一个写窗口。仅其他窗口订阅，防止较早的写入回调回滚滑块。
      if (observe) {
        const stop = await watchStoreKey(store, key, () => {
          if (generation === this.generation)
            void refresh().catch(fail)
        })
        if (generation !== this.generation)
          return stop()
        unlisten = stop
      }
      await refresh()
    }).catch(fail)
    return () => {
      if (this.generation === generation)
        this.generation++
      unlisten?.()
    }
  }

  save(next: T) {
    if (!this.ready)
      return
    const key = this.key
    const generation = this.generation
    const value = this.normalize(next)
    this.value = value
    const revision = ++this.revision
    this.pending = withConfigWrite(async () => {
      const store = await initStore()
      const previous = await store.get(key)
      try {
        if (value === null)
          await store.delete(key)
        else
          await store.set(key, value)
        await store.save()
      }
      catch (error) {
        if (previous === undefined)
          await store.delete(key)
        else
          await store.set(key, previous)
        throw error
      }
    }).then(() => {
      if (generation === this.generation) {
        this.committed = value
        this.failed = false
      }
    })
    void this.pending.catch((error) => {
      logger.error('Failed to save local note display options', error)
      if (generation === this.generation && revision === this.revision) {
        this.value = this.committed
        this.failed = true
        appState.setError(i18n.t('desktopNotes.focus.failed'))
      }
    })
  }

  async flush() {
    const write = this.pending
    try {
      await write
    }
    finally {
      // 本次关闭必须收到失败。内存已回滚，下次关闭不重复抛出旧错误。
      if (write === this.pending)
        this.pending = Promise.resolve()
    }
  }
}

class DisplayStore extends LocalDisplay<DisplayOptions> {
  actualPosition = $state('')
  count = $state(0)
  paused = $state(false)
  unavailable = $state(false)

  update(patch: Partial<DisplayOptions>) {
    this.save({ ...this.value, ...patch })
  }
}

export const displayOptions = new DisplayStore(normalizeDisplay)
export const createPaperOverride = () => new LocalDisplay(transparency)
