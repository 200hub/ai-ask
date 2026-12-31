import type { AIPlatform } from 'ai-ask-shared/platforms'
import type { TaskChange } from './home'
import type { DeviceLibrary, Library, LocalNote, NoteDraft, SyncSettings } from './library'
import { capacitor } from '@h-ai/capacitor'
import { platformConfigUrlSchema } from 'ai-ask-contract'
import { i18n } from 'ai-ask-shared/i18n'
import { mergeNoteFields } from 'ai-ask-shared/note-sync'
import { mergePlatformConfigRows, recordPlatformConfigChanges } from 'ai-ask-shared/platform-config-sync'
import { watchSyncChanges } from 'ai-ask-shared/sync-watch'
import { AppError, CloudService, errorText, getData } from './cloud'
import { taskContent } from './home'
import { accountKey, attachAccount, baseBeforeEdit, currentLibrary, emptyLibrary, mergeSyncedNotes, sameNoteDraft, saveConflictCopy, saveLocalNote, updateLibrary } from './library'
import { NoteWidgets } from './native'
import { readDevice, writeDevice } from './persistence'

const supabaseUrl = import.meta.env.PUBLIC_SUPABASE_URL ?? ''
const haiUrl = import.meta.env.PUBLIC_API_BASE ?? ''
const defaultSettings: SyncSettings = supabaseUrl || !haiUrl
  ? { provider: 'supabase', server: supabaseUrl, publicKey: import.meta.env.PUBLIC_SUPABASE_KEY ?? '' }
  : { provider: 'hai', server: haiUrl, publicKey: '' }

function saveEditorDraft(library: Library, draft: NoteDraft, userId: string, opened?: LocalNote): LocalNote {
  if (!opened)
    return saveLocalNote(draft, userId)
  const note = library.notes.find(item => item.id === opened.id)
  if (note?.deleted_at === null && sameNoteDraft(note, opened))
    return saveLocalNote(draft, userId, note)
  // 编辑期间收到推送，以打开时看到的内容为共同版本，避免覆盖另一端的修改。
  const edited = saveLocalNote(draft, userId, opened)
  if (sameNoteDraft(edited, opened))
    throw new AppError('android.notes.conflict')
  const merged = note?.deleted_at === null && mergeNoteFields(opened, edited, note)
  return merged
    ? saveLocalNote({ ...merged, kind: merged.bounds.kind ?? 'markdown' }, userId, note)
    : saveConflictCopy(edited, userId)
}

/** 保存与身份切换分别排队。同步合并在保存队列内重读最新本机版本。 */
export class Workspace {
  private data = $state.raw<DeviceLibrary>({ ...defaultSettings, account: null, local: emptyLibrary, accounts: {} })
  private writes = Promise.resolve()
  private cloudOperations = Promise.resolve()
  private cloud?: CloudService
  private syncJob?: Promise<void>
  private syncAfterWrite = false

  ready = $state(false)
  syncing = $state(false)
  syncError = $state('')
  noteSyncFailed = $state(false)
  beforeSessionExpiry?: () => Promise<void>

  get scope() { return accountKey(this.data) }
  get account() { return this.data.account }
  get syncEnabled() { return this.data.syncEnabled !== false }
  get server() { return this.data.server }
  get syncSettings(): SyncSettings {
    const { provider, server, publicKey } = this.data
    return { provider, server, publicKey }
  }

  get library() { return currentLibrary(this.data) }

  private async loadDevice() {
    const stored = await readDevice()
    // 本机保存的服务信息只用于隔离账号，不能决定凭据的发送地址。
    const sameService = stored?.server === defaultSettings.server && stored.provider === defaultSettings.provider
    if (stored)
      this.data = { ...stored, ...defaultSettings, account: sameService ? stored.account : null }
  }

  async initialize(widgetOnly = false): Promise<void> {
    getData(await capacitor.init())
    await this.loadDevice()
    // 任务窗先核对本机归属。只有主程序未运行且用户触发同步时才临时使用凭据。
    if (widgetOnly) {
      this.ready = true
      return
    }
    this.cloud ??= new CloudService()
    if (!this.data.account && await this.cloud.hasCredentials())
      await this.cloud.clearCredentials()

    if (this.data.account && (!this.data.server || !await this.cloud.hasCredentials()))
      await this.expireSession(this.scope)
    this.ready = true
  }

  private async expireSession(scope: string | null) {
    await this.beforeSessionExpiry?.()
    await this.commit((device) => {
      this.verifyScope(device, scope)
      return { ...device, account: null }
    })
    this.syncError = i18n.t('android.sync.sessionExpired')
  }

  private queueWrite(action: () => Promise<void>): Promise<void> {
    const next = this.writes.then(action)
    this.writes = next.catch(() => {})
    return next
  }

  /** 其他窗口已提交。排在本窗口进行中的事务后面读取，不回写旧快照。 */
  async refreshFromDevice() {
    await this.queueWrite(() => this.loadDevice())
    this.scheduleSync(true)
  }

  /**
   * 在持有账号会话的窗口中完成一次组件同步。只读本机的任务窗不保留云端会话。
   * @param owner - 组件绑定的非空账号归属
   * @param uploadOnly - 保存后仅补传尚未同步的便签
   * @throws 同步失败或账号切换时拒绝进入编辑
   * @example await workspace.syncForWidget(target.owner)
   */
  async syncForWidget(owner: string, uploadOnly = false) {
    if (!owner || !this.ready || this.scope !== owner)
      throw new AppError('android.sync.accountChanged')
    const refresh = async (cloud: CloudService) => {
      // 排在登录、退出和在途同步之后，按点击后的本机快照重新核对归属。
      await this.queueWrite(() => this.loadDevice())
      this.verifyScope(this.data, owner)
      if (!this.syncEnabled)
        return
      // 主程序收到组件保存通知时可能已经完成上传。手动刷新与编辑前仍要重新拉取。
      if (uploadOnly && !this.library.notes.some(note => note.dirty))
        return
      if (!await cloud.hasCredentials()) {
        await this.expireSession(owner)
        throw new AppError('android.sync.sessionExpired')
      }
      const synced = await this.synchronize(cloud)
      if (!this.account)
        throw new AppError('android.sync.sessionExpired')
      this.verifyScope(this.data, owner)
      if (!synced)
        throw new AppError('android.notes.widgetSyncFailed')
    }
    return this.cloud ? this.queueCloud(refresh) : refresh(new CloudService())
  }

  private commit(change: (device: DeviceLibrary) => DeviceLibrary): Promise<void> {
    return this.queueWrite(async () => {
      const scope = this.scope
      for (let attempt = 0; ; attempt++) {
        this.verifyScope(this.data, scope)
        const data = change(this.data)
        try {
          await writeDevice(data)
          this.data = data
          return
        }
        catch (error) {
          if ((error as { code?: string })?.code !== 'STALE_WORKSPACE')
            throw error
          // 另一窗口先提交时，基于最新内容重做原操作并重新核对归属和版本。
          await this.loadDevice()
          if (attempt >= 2)
            throw new AppError('android.notes.changed')
        }
      }
    })
  }

  private queueCloud<T>(action: (cloud: CloudService) => Promise<T>): Promise<T> {
    const next = this.cloudOperations.then(() => action(this.cloud!))
    this.cloudOperations = next.then(() => {}, () => {})
    return next
  }

  private verifyScope(device: DeviceLibrary, expected: string | null) {
    if (accountKey(device) !== expected)
      throw new AppError('android.sync.accountChanged')
  }

  /**
   * 在本机写入队列里核对归属与正文，避免把勾选写到已被桌面重排或删除的任务。
   * @param opened - 触摸时显示的便签
   * @param index - 从零开始的任务序号
   * @param scope - 显示时的工作区归属
   * @throws 归属、任务或存储变化时拒绝写入
   * @example await workspace.toggleTask(note, 0, workspace.scope)
   */
  async toggleTask(opened: LocalNote, index: number, scope: string | null): Promise<void> {
    await this.changeTask(opened, { action: 'toggle', index }, scope)
  }

  /**
   * 小组件与应用共用写入队列，保存后立即安排同步。
   * @param opened - 交互开始时显示的便签
   * @param change - 修改的任务及操作
   * @param scope - 打开时的账号及服务归属
   * @throws 归属或内容变更时保留原数据
   * @example await workspace.changeTask(note, { action: 'delete', index: 0 }, workspace.scope)
   */
  async changeTask(opened: LocalNote, change: TaskChange, scope: string | null): Promise<LocalNote> {
    let saved!: LocalNote
    await this.commit((device) => {
      this.verifyScope(device, scope)
      return updateLibrary(device, (library) => {
        const current = library.notes.find(note => note.id === opened.id)
        if (current?.deleted_at !== null || current.updated_at !== opened.updated_at || current.content !== opened.content)
          throw new AppError('android.notes.changed')
        const updated = {
          ...current,
          content: taskContent(current, change),
          base: baseBeforeEdit(current),
          updated_at: Math.max(Date.now(), current.updated_at + 1),
          dirty: true,
        }
        saved = updated
        return { ...library, notes: library.notes.map(note => note === current ? updated : note) }
      })
    })
    this.scheduleSync(true)
    return saved
  }

  /** 只覆盖用户直接修改的字段，保留排队期间的勾选、排序及其他字段变化。 */
  async patchTodo(opened: LocalNote, patch: { title: string } | { color: LocalNote['color'] }, scope: string | null) {
    await this.commit((device) => {
      this.verifyScope(device, scope)
      return updateLibrary(device, (library) => {
        const note = library.notes.find(item => item.id === opened.id)
        if (note?.deleted_at !== null || note.bounds.kind !== 'todo')
          throw new AppError('android.notes.changed')
        if ('title' in patch && note.title !== opened.title && note.title !== patch.title)
          throw new AppError('android.notes.conflict')
        const updated = saveLocalNote({ ...note, ...patch, kind: 'todo' }, device.account?.userId ?? '', note)
        return { ...library, notes: library.notes.map(row => row === note ? updated : row) }
      })
    })
    this.scheduleSync(true)
  }

  async saveNoteVersion(draft: NoteDraft, scope: string | null, original?: LocalNote): Promise<LocalNote> {
    let saved!: LocalNote
    await this.commit((device) => {
      this.verifyScope(device, scope)
      return updateLibrary(device, (library) => {
        const note = saveEditorDraft(library, draft, device.account?.userId ?? '', original)
        saved = note
        return { ...library, notes: [note, ...library.notes.filter(item => item.id !== note.id)] }
      })
    })
    this.scheduleSync(true)
    return saved
  }

  async saveNote(draft: NoteDraft, scope: string | null, original?: LocalNote): Promise<string> {
    return (await this.saveNoteVersion(draft, scope, original)).id
  }

  async deleteNote(original: LocalNote, scope: string | null): Promise<void> {
    await this.commit((device) => {
      this.verifyScope(device, scope)
      return updateLibrary(device, (library) => {
        const existing = library.notes.find(item => item.id === original.id)
        if (existing?.deleted_at !== null || !sameNoteDraft(existing, original))
          throw new AppError('android.notes.conflict')
        const timestamp = Math.max(Date.now(), existing.updated_at + 1)
        return {
          ...library,
          notes: library.notes.map(note => note === existing ? { ...note, base: baseBeforeEdit(note), deleted_at: timestamp, updated_at: timestamp, dirty: true } : note),
        }
      })
    })
    this.scheduleSync(true)
  }

  async updatePlatforms(change: (platforms: AIPlatform[]) => AIPlatform[]): Promise<void> {
    const scope = this.scope
    await this.commit((device) => {
      this.verifyScope(device, scope)
      return updateLibrary(device, library => ({
        ...library,
        platformConfig: recordPlatformConfigChanges(library.platformConfig, change(library.platformConfig.platforms), Date.now()),
      }))
    })
    this.scheduleSync(true)
  }

  async addPlatform(name: string, url: string): Promise<void> {
    const valid = platformConfigUrlSchema.safeParse(url.trim())
    if (!valid.success || !name.trim())
      throw new AppError('android.models.invalidPlatform')
    const id = `custom-${crypto.randomUUID()}`
    await this.updatePlatforms(platforms => [...platforms, {
      id,
      name: name.trim(),
      url: valid.data,
      icon: '',
      enabled: true,
      sortOrder: Math.max(0, ...platforms.map(item => item.sortOrder)) + 1,
      isCustom: true,
    }])
  }

  async authenticate(email: string, password: string, register: boolean): Promise<void> {
    await this.queueCloud(async (cloud) => {
      if (this.data.account)
        throw new AppError('android.sync.accountChanged')
      if (await cloud.hasCredentials())
        await cloud.clearCredentials()
      const account = await cloud.authenticate(this.syncSettings, email, password, register)
      try {
        await this.commit(device => attachAccount(device, account))
      }
      catch (error) {
        await cloud.signOut(this.syncSettings)
        throw error
      }
      this.syncError = ''
      this.noteSyncFailed = false
    })
  }

  resetPassword(email: string): Promise<void> {
    const settings = this.syncSettings
    return this.queueCloud(async (cloud) => {
      if (this.account || this.data.server !== settings.server || this.data.provider !== settings.provider || this.data.publicKey !== settings.publicKey)
        throw new AppError('android.sync.accountChanged')
      await cloud.resetPassword(settings, email)
    })
  }

  async signOut(): Promise<void> {
    await this.queueCloud(async (cloud) => {
      await cloud.signOut(this.syncSettings)
      await this.commit(device => ({ ...device, account: null }))
      this.syncError = ''
      this.noteSyncFailed = false
    })
  }

  async setSyncEnabled(enabled: boolean) {
    const owner = this.scope
    await this.queueCloud(async () => {
      await this.commit((device) => {
        this.verifyScope(device, owner)
        return { ...device, syncEnabled: enabled }
      })
      this.syncError = ''
      this.noteSyncFailed = false
    })
  }

  private canAutoSync() {
    return this.ready && this.syncEnabled && this.cloud && this.account && navigator.onLine !== false
  }

  scheduleSync(afterWrite = false) {
    if (!this.canAutoSync())
      return
    if (afterWrite && this.syncJob)
      this.syncAfterWrite = true
    void this.sync()
  }

  watchChanges() {
    if (!this.ready || !this.syncEnabled || !this.account || !this.cloud)
      return
    const wake = (tick: () => void) => {
      const listener = NoteWidgets.addListener('syncTick', tick)
      return {
        schedule(delayMs: number) {
          // 桥接不可用时仍有网页定时器，恢复前台也会补拉。
          void NoteWidgets.scheduleCheck({ delayMs }).catch(() => {})
        },
        stop() {
          void listener.then(handle => handle.remove()).catch(() => {})
        },
      }
    }
    return watchSyncChanges(changed => this.scheduleSync(changed), this.cloud.watcher(this.syncSettings, this.account.userId), capacitor.isNative() ? wake : undefined)
  }

  /** 仅在已核对账号且便签合并落盘后返回成功。平台配置的独立错误保留在设置页。 */
  private async synchronize(cloud: CloudService) {
    const account = this.data.account
    if (!account || !this.syncEnabled)
      return false
    const scope = this.scope
    const snapshot = this.library
    this.syncing = true
    try {
      const result = await cloud.synchronize(this.syncSettings, account, snapshot)
      await this.commit((device) => {
        this.verifyScope(device, scope)
        return updateLibrary(device, library => ({
          notes: mergeSyncedNotes(library.notes, result.notes, account.userId, snapshot.notes),
          platformConfig: result.platforms ? mergePlatformConfigRows(library.platformConfig, result.platforms, snapshot.platformConfig.rows) : library.platformConfig,
          syncedAt: Date.now(),
        }))
      })
      this.syncError = result.platformError
      this.noteSyncFailed = false
      return true
    }
    catch (error) {
      this.syncError = errorText(error, 'android.sync.syncFailed')
      this.noteSyncFailed = true
      // 刷新令牌明确失效时，框架已清除凭据。离线失败继续保留当前账号资料。
      if (!await cloud.hasCredentials().catch(() => true))
        await this.expireSession(scope).catch(() => {})
      return false
    }
    finally {
      this.syncing = false
    }
  }

  /** 同一时间仅运行一次云同步。失败保留脏记录，下次启动或联网时再次发送。 */
  sync(): Promise<void> {
    if (this.syncJob)
      return this.syncJob
    this.syncJob = this.queueCloud(async (cloud) => {
      this.syncAfterWrite = false
      await this.synchronize(cloud)
    }).finally(() => {
      this.syncJob = undefined
      if (this.syncAfterWrite && this.canAutoSync())
        return this.sync()
    })
    return this.syncJob
  }
}
