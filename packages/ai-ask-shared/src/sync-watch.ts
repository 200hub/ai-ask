export type RemoteWatch = (change: () => void, state: (connected: boolean) => void) => () => void

/** 在线时以数据库通知为主。通知仅用于唤醒，重连和轮询仍读完整的账号快照。 */
export function watchSyncChanges(refresh: (changed?: boolean) => void, watch?: RemoteWatch, wake?: (tick: () => void) => () => void) {
  let stopRemote: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout>
  let burst: ReturnType<typeof setTimeout> | undefined
  let connected = false
  let active = true
  let lastConnect = 0
  let nextCheck = 0
  function onChange() {
    if (!active || burst !== undefined)
      return
    burst = setTimeout(() => {
      burst = undefined
      refresh(true)
    }, 80)
  }
  function connect() {
    stopRemote?.()
    lastConnect = Date.now()
    stopRemote = watch?.(onChange, (value) => {
      if (active && connected !== value) {
        connected = value
        schedule()
      }
    })
  }
  function schedule() {
    clearTimeout(timer)
    const interval = connected ? 60_000 : 5_000
    nextCheck = Date.now() + interval
    timer = setTimeout(poll, interval)
  }
  function poll() {
    if (navigator.onLine !== false) {
      if (watch && !connected && Date.now() - lastConnect >= 30_000)
        connect()
      refresh()
    }
    schedule()
  }
  // Android 会限制隐藏网页的计时器。原生服务只唤醒到期的检查，共用同一订阅和同步队列。
  function tick() {
    if (!active)
      return
    if (burst !== undefined) {
      clearTimeout(burst)
      burst = undefined
      refresh(true)
      schedule()
    }
    else if (Date.now() >= nextCheck - 250) {
      poll()
    }
  }
  function online() {
    if (watch && !connected)
      connect()
    refresh(true)
  }
  function focus() {
    if (!document.hidden && navigator.onLine !== false)
      refresh()
  }
  connect()
  schedule()
  const stopWake = wake?.(tick)
  window.addEventListener('online', online)
  window.addEventListener('focus', focus)
  document.addEventListener('visibilitychange', focus)
  return () => {
    active = false
    stopWake?.()
    clearTimeout(timer)
    clearTimeout(burst)
    window.removeEventListener('online', online)
    window.removeEventListener('focus', focus)
    document.removeEventListener('visibilitychange', focus)
    stopRemote?.()
  }
}
