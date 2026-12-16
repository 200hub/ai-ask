import type { WidgetTarget } from './native'
import type { Workspace } from './workspace.svelte'
import { capacitor } from '@h-ai/capacitor'
import { AppError } from './cloud'

const sessionLock = 'ai-ask-cloud-session'
const syncChannel = 'ai-ask-widget-sync'
const syncFailure = 'android.notes.widgetSyncFailed'

function canCoordinate() {
  return Boolean(navigator.locks) && typeof BroadcastChannel !== 'undefined'
}

/**
 * 主窗口独占云端会话。组件只通过同源通道请求同步，凭据和正文不跨窗口传递。
 * @param workspace - 主窗口工作区
 * @param initialize - 取得会话使用权后恢复本机数据和登录状态
 * @returns 卸载时释放通道与会话锁
 * @example const stop = hostWidgetSync(workspace, initialize)
 */
export function hostWidgetSync(workspace: Workspace, initialize: () => Promise<void>) {
  if (!capacitor.isNative() || !canCoordinate()) {
    void initialize()
    return
  }
  let release!: () => void
  const stopped = new Promise<void>((resolve) => {
    release = resolve
  })
  void navigator.locks.request(sessionLock, async () => {
    const channel = new BroadcastChannel(syncChannel)
    const ready = initialize()
    channel.onmessage = async ({ data }) => {
      if (typeof data?.id !== 'string' || typeof data.owner !== 'string')
        return
      let error = ''
      try {
        await ready
        await workspace.syncForWidget(data.owner, data.uploadOnly === true)
      }
      catch (cause) {
        error = cause instanceof AppError ? cause.key : syncFailure
      }
      channel.postMessage({ id: data.id, error })
    }
    await stopped
    channel.close()
  })
  return release
}

async function requestSync(owner: string, uploadOnly: boolean) {
  const channel = new BroadcastChannel(syncChannel)
  const id = crypto.randomUUID()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      // 主窗口在同步期间被销毁时，不能把没有回执当作成功，也不能并发刷新令牌。
      timer = setTimeout(() => reject(new AppError(syncFailure)), 45_000)
      channel.onmessage = ({ data }) => {
        if (data?.id !== id || typeof data.error !== 'string')
          return
        if (data.error)
          reject(new AppError(data.error))
        else
          resolve()
      }
      channel.postMessage({ id, owner, uploadOnly })
    })
  }
  finally {
    clearTimeout(timer)
    channel.close()
  }
}

/**
 * 主窗口在运行时等待其同步回执，否则在组件窗口独立完成本次同步。
 * @param workspace - 组件工作区
 * @param owner - 点击时的工作区归属，本机便签为空串
 * @param uploadOnly - 关闭编辑面板前只需要确认上传
 * @example await syncWidget(workspace, request.owner)
 */
export async function syncWidget(workspace: Workspace, owner: string, uploadOnly = false) {
  if (owner !== (workspace.scope ?? ''))
    throw new AppError('android.sync.accountChanged')
  if (!owner)
    return
  if (!canCoordinate())
    throw new AppError(syncFailure)
  // 连续点开两个组件时，后者先等前者结束，避免把另一个临时窗口当成主程序。
  await navigator.locks.request(syncChannel, () => navigator.locks.request(sessionLock, { ifAvailable: true }, async (lock) => {
    if (lock)
      return workspace.syncForWidget(owner, uploadOnly)
    try {
      await requestSync(owner, uploadOnly)
    }
    finally {
      await workspace.refreshFromDevice()
    }
  }))
  if (workspace.scope !== owner)
    throw new AppError('android.sync.accountChanged')
}

/**
 * 同步前后核对被点中的任务。新增只依赖最新便签，已有任务不能把旧序号套到新列表。
 * @param workspace - 组件工作区
 * @param target - 启动器传入的操作
 * @returns 核对后的操作，供编辑面板使用
 * @example const action = await prepareWidgetAction(workspace, request)
 */
export async function prepareWidgetAction(workspace: Workspace, target: WidgetTarget) {
  const selected = () => workspace.library.notes.find(note => note.id === target.id && note.deleted_at === null)
  const previous = selected()
  await syncWidget(workspace, target.owner)
  if (target.action === 'refresh')
    return target
  const current = selected()
  if (current?.bounds.kind !== 'todo' || (target.action !== 'add'
    && (previous?.updated_at !== target.version || previous.content !== current.content))) {
    throw new AppError('android.notes.changed')
  }
  return { ...target, version: current.updated_at }
}
