export type RemoteWatch = (change: () => void, state: (connected: boolean) => void) => () => void

/** 在线时以数据库通知为主。通知仅用于唤醒，重连和轮询仍读完整的账号快照。 */
export function watchSyncChanges(refresh: (changed?: boolean) => void, watch?: RemoteWatch) {
  let stopRemote: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout>
  let burst: ReturnType<typeof setTimeout> | undefined
  let connected = false
  let active = true
  let lastConnect = 0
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
    timer = setTimeout(() => {
      if (navigator.onLine !== false) {
        if (watch && !connected && Date.now() - lastConnect >= 30_000)
          connect()
        refresh()
      }
      schedule()
    }, connected ? 60_000 : 5_000)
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
  window.addEventListener('online', online)
  window.addEventListener('focus', focus)
  document.addEventListener('visibilitychange', focus)
  return () => {
    active = false
    clearTimeout(timer)
    clearTimeout(burst)
    window.removeEventListener('online', online)
    window.removeEventListener('focus', focus)
    document.removeEventListener('visibilitychange', focus)
    stopRemote?.()
  }
}
