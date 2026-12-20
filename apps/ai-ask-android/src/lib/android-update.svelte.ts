import { capacitor } from '@h-ai/capacitor'
import { i18n } from 'ai-ask-shared/i18n'
import { logger } from 'ai-ask-shared/logger'
import gt from 'semver/functions/gt.js'
import { AppUpdates } from './native'
import { checkForUpdate, installedVersion } from './updates'

const checkInterval = 6 * 60 * 60 * 1000
const retryInterval = 15 * 60 * 1000

/** 主窗口与设置页共享同一下载状态。@example await androidUpdate.refresh(true) */
export class AndroidUpdate {
  installed = $state<Awaited<ReturnType<typeof installedVersion>>>()
  browserUpdate = $state<Awaited<ReturnType<typeof checkForUpdate>>>()
  pending = $state('')
  ready = $state('')
  current = $state(false)
  checking = $state(false)
  installing = $state(false)
  permission = $state(false)
  error = $state('')
  private dismissed = $state('')
  prompt = $derived(!!this.ready && this.ready !== this.dismissed)
  private nextCheck = 0
  private running = false
  private schedule?: () => void

  /** 前台恢复时先认领系统任务和缓存，手动检查跳过限频。@example await androidUpdate.refresh() */
  async refresh(manual = false) {
    if (this.running || this.installing)
      return
    this.running = true
    let stage = 'read'
    try {
      this.installed ??= await installedVersion()
      stage = 'status'
      const state = capacitor.isNative() ? await AppUpdates.status() : { enabled: false }
      const previous = this.pending
      this.pending = state.pending && state.pending !== state.ready ? state.pending : ''
      this.ready = state.ready && gt(state.ready, this.installed.version) ? state.ready : ''
      if (this.pending)
        return
      if (previous) {
        if (this.ready !== previous) {
          this.error = 'android.update.downloadFailed'
          this.nextCheck = Date.now() + retryInterval
        }
        else {
          this.permission = false
          this.error = ''
        }
        if (!manual)
          return
      }
      // 冷启动时先交付已验签的本地包，离线也能直接安装。
      if (!manual && (!state.enabled || (this.ready && !this.nextCheck))) {
        this.nextCheck = Date.now() + checkInterval
        return
      }
      if (!manual && Date.now() < this.nextCheck)
        return

      this.checking = true
      this.error = ''
      this.current = false
      this.browserUpdate = undefined
      stage = 'check'
      const candidate = await checkForUpdate(this.installed.version)
      if (!state.enabled) {
        this.browserUpdate = candidate
      }
      else if (candidate && (!this.ready || gt(candidate.version, this.ready))) {
        stage = 'download'
        const { version, size, sha256 } = candidate
        await AppUpdates.download({
          version,
          size,
          sha256,
          title: i18n.t('general.autoUpdate'),
          message: i18n.format('android.update.ready', { version }),
        })
        this.pending = version
      }
      this.current = !candidate && !this.ready
      this.nextCheck = Date.now() + checkInterval
    }
    catch {
      this.error = stage === 'read' ? 'android.update.readFailed' : stage === 'download' ? 'android.update.downloadFailed' : 'update.checkFailed'
      this.nextCheck = Date.now() + retryInterval
      logger.warn('Android update check failed', { stage })
    }
    finally {
      this.running = false
      this.checking = false
      this.schedule?.()
    }
  }

  /** 暂时隐藏提示，设置页仍保留安装按钮。@example androidUpdate.dismiss() */
  dismiss() {
    this.dismissed = this.ready
  }

  /** 仅由用户点击触发，缺少权限时先打开系统授权页。@example await androidUpdate.install() */
  async install() {
    if (!this.ready || this.pending || this.installing || this.checking)
      return
    this.installing = true
    this.error = ''
    this.permission = false
    try {
      this.permission = (await AppUpdates.install({ version: this.ready })).permission
    }
    catch {
      this.error = 'android.update.installFailed'
      this.nextCheck = 0
      logger.warn('Failed to open Android update installer')
    }
    finally { this.installing = false }
  }

  /** 可见时轮询当前任务，回到前台或重新联网时补查。@example const stop = androidUpdate.start() */
  start() {
    let timer: ReturnType<typeof setTimeout>
    const wake = () => {
      clearTimeout(timer)
      if (!document.hidden)
        void this.refresh()
    }
    const reconnect = () => {
      if (this.error === 'update.checkFailed')
        this.nextCheck = 0
      wake()
    }
    this.schedule = () => {
      clearTimeout(timer)
      if (!document.hidden)
        timer = setTimeout(wake, this.pending ? 2000 : Math.max(60_000, this.nextCheck - Date.now()))
    }
    wake()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', reconnect)
    return () => {
      this.schedule = undefined
      clearTimeout(timer)
      window.removeEventListener('online', reconnect)
      document.removeEventListener('visibilitychange', wake)
    }
  }
}

export const androidUpdate = new AndroidUpdate()
