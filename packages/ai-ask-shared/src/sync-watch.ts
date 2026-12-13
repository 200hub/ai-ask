export type RemoteWatch = (change: () => void, state: (connected: boolean) => void) => () => void

/** 原生单次定时器，延迟为零时取消。 @example wake.schedule(60_000) */
interface BackgroundWake {
  /** 按毫秒重新安排下一次检查。 */
  schedule: (delayMs: number) => void
  /** 取消定时器并移除监听。 */
  stop: () => void
}

/**
 * 通知、联网和前台恢复共用同步入口。只在原生应用隐藏时降低兜底频率。
 * @param refresh - 有变更时即使同步在途也应再补拉一次
 * @param watch - 订阅当前账号的数据库变更
 * @param wake - 网页计时器被冻结时由宿主唤醒
 * @returns 停止全部计时器和监听的函数
 * @example const stop = watchSyncChanges(refresh, watch)
 */
export function watchSyncChanges(refresh: (changed?: boolean) => void, watch?: RemoteWatch, wake?: (tick: () => void) => BackgroundWake) {
  let stopRemote: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let burst: ReturnType<typeof setTimeout> | undefined
  let connected = false
  let active = true
  let generation = 0
  let lastConnect = 0
  let nextCheck = 0
  let armed = false
  let lastResume = -Infinity
  const native = wake?.(tick)
  const online = () => active && navigator.onLine !== false

  function disconnect() {
    generation++
    connected = false
    stopRemote?.()
    stopRemote = undefined
  }

  function connect() {
    if (!watch || !online())
      return
    disconnect()
    lastConnect = Date.now()
    const current = generation
    stopRemote = watch(() => {
      if (current !== generation || !online() || burst !== undefined)
        return
      burst = setTimeout(flushChanges, 80)
    }, (value) => {
      if (current === generation && online() && connected !== value) {
        connected = value
        schedule()
      }
    })
  }

  function flushChanges() {
    clearTimeout(burst)
    burst = undefined
    if (online())
      refresh(true)
  }

  function schedule() {
    clearTimeout(timer)
    const background = native && document.hidden
    const interval = background ? (connected ? 300_000 : 60_000) : (connected ? 60_000 : 5_000)
    nextCheck = Date.now() + interval
    // 网页与原生均使用同一截止时间。先到的回调会重新安排两者，防止重复拉取。
    timer = setTimeout(poll, interval)
    if (background || armed)
      native?.schedule(background ? interval : 0)
    armed = Boolean(background)
  }

  function poll() {
    if (!online())
      return
    if (!connected && Date.now() - lastConnect >= 30_000)
      connect()
    if (burst !== undefined)
      flushChanges()
    else
      refresh()
    schedule()
  }

  function tick() {
    if (online() && (burst !== undefined || Date.now() >= nextCheck - 250))
      poll()
  }

  function offline() {
    clearTimeout(timer)
    clearTimeout(burst)
    burst = undefined
    if (armed)
      native?.schedule(0)
    armed = false
    disconnect()
  }

  function reconnect() {
    if (!online())
      return
    if (!stopRemote)
      connect()
    lastResume = Date.now()
    flushChanges()
    schedule()
  }

  function focus() {
    if (!online() || document.hidden || Date.now() - lastResume < 500)
      return
    lastResume = Date.now()
    if (burst !== undefined)
      flushChanges()
    else
      refresh()
  }

  function visibility() {
    if (native && online())
      schedule()
    if (document.hidden)
      lastResume = -Infinity
    else
      focus()
  }

  if (online()) {
    connect()
    schedule()
  }
  window.addEventListener('offline', offline)
  window.addEventListener('online', reconnect)
  window.addEventListener('focus', focus)
  document.addEventListener('visibilitychange', visibility)
  return () => {
    active = false
    offline()
    native?.stop()
    window.removeEventListener('offline', offline)
    window.removeEventListener('online', reconnect)
    window.removeEventListener('focus', focus)
    document.removeEventListener('visibilitychange', visibility)
  }
}
