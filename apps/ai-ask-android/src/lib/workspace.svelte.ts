import type { AIPlatform } from 'ai-ask-shared/platforms'
import type { Account, DeviceLibrary, LocalNote, NoteDraft, SyncSettings } from './library'
import { capacitor } from '@h-ai/capacitor'
import { platformConfigUrlSchema } from 'ai-ask-contract'
import { mergePlatformConfigRows, recordPlatformConfigChanges } from 'ai-ask-shared/platform-config-sync'
import { AppError, CloudService, errorText, getData, validateSettings } from './cloud'
import { accountKey, attachAccount, currentLibrary, emptyLibrary, mergeSyncedNotes, saveLocalNote, updateLibrary } from './library'
import { readDevice, writeDevice } from './persistence'

const runtime = (globalThis as typeof globalThis & { AI_ASK_CONFIG?: Record<string, string> }).AI_ASK_CONFIG
const supabaseUrl = import.meta.env.PUBLIC_SUPABASE_URL ?? ''
const haiUrl = import.meta.env.PUBLIC_API_BASE ?? runtime?.PUBLIC_API_BASE ?? ''
const defaultSettings: SyncSettings = supabaseUrl || !haiUrl
  ? { provider: 'supabase', server: supabaseUrl, publicKey: import.meta.env.PUBLIC_SUPABASE_KEY ?? '' }
  : { provider: 'hai', server: haiUrl, publicKey: '' }

/** 保存与身份切换分别排队。同步合并在保存队列内重读最新本机版本。 */
export class Workspace {
  private data = $state.raw<DeviceLibrary>({ ...defaultSettings, account: null, local: emptyLibrary, accounts: {} })
  private writes = Promise.resolve()
  private cloudOperations = Promise.resolve()
  private cloud?: CloudService
  private syncJob?: Promise<void>

  ready = $state(false)
  syncing = $state(false)
  syncError = $state('')

  get scope() { return accountKey(this.data) }
  get account() { return this.data.account }
  get server() { return this.data.server }
  get syncSettings(): SyncSettings {
    const { provider, server, publicKey } = this.data
    return { provider, server, publicKey }
  }

  get library() { return currentLibrary(this.data) }

  async initialize(): Promise<void> {
    getData(await capacitor.init())
    this.cloud ??= new CloudService()
    const stored = await readDevice()
    if (stored)
      this.data = { ...stored, provider: stored.provider ?? 'hai', publicKey: stored.publicKey ?? '' }
    else
      this.data = { ...this.data, ...defaultSettings }

    if (this.data.account) {
      if (!this.data.server || !await this.cloud.hasCredentials())
        await this.commit(device => ({ ...device, account: null }))
    }
    this.ready = true
  }

  private commit(change: (device: DeviceLibrary) => DeviceLibrary): Promise<void> {
    const next = this.writes.then(async () => {
      const data = change(this.data)
      await writeDevice(data)
      this.data = data
    })
    this.writes = next.catch(() => {})
    return next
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

  async saveNote(draft: NoteDraft, scope: string | null, original?: LocalNote): Promise<void> {
    await this.commit((device) => {
      this.verifyScope(device, scope)
      return updateLibrary(device, (library) => {
        const existing = library.notes.find(note => note.id === original?.id)
        if (original && (!existing || existing.deleted_at !== null || existing.updated_at !== original.updated_at))
          throw new AppError('android.notes.conflict')
        const note = saveLocalNote(draft, device.account?.userId ?? '', existing)
        return { ...library, notes: [note, ...library.notes.filter(item => item.id !== note.id)] }
      })
    })
    this.scheduleSync()
  }

  async deleteNote(id: string, scope: string | null): Promise<void> {
    await this.commit((device) => {
      this.verifyScope(device, scope)
      return updateLibrary(device, library => ({
        ...library,
        notes: library.notes.map((note) => {
          if (note.id !== id || note.deleted_at !== null)
            return note
          const timestamp = Math.max(Date.now(), note.updated_at + 1)
          return { ...note, deleted_at: timestamp, updated_at: timestamp, dirty: true }
        }),
      }))
    })
    this.scheduleSync()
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
    this.scheduleSync()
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

  async changeServer(settings: SyncSettings): Promise<void> {
    const next = validateSettings(settings)
    await this.queueCloud(async (cloud) => {
      if (next.server === this.data.server && next.provider === this.data.provider && next.publicKey === this.data.publicKey)
        return
      await cloud.signOut(this.syncSettings)
      await this.commit(device => ({ ...device, ...next, account: null }))
      this.syncError = ''
    })
  }

  async authenticate(email: string, password: string, register: boolean): Promise<void> {
    await this.queueCloud(async (cloud) => {
      if (this.data.account)
        throw new AppError('android.sync.accountChanged')
      if (await cloud.hasCredentials())
        await cloud.signOut(this.syncSettings)
      const account = await cloud.authenticate(this.syncSettings, email, password, register)
      try {
        await this.commit(device => attachAccount(device, account))
      }
      catch (error) {
        await cloud.signOut(this.syncSettings)
        throw error
      }
      this.syncError = ''
    })
    this.scheduleSync()
  }

  async signOut(): Promise<void> {
    await this.queueCloud(async (cloud) => {
      await cloud.signOut(this.syncSettings)
      await this.commit(device => ({ ...device, account: null }))
      this.syncError = ''
    })
  }

  scheduleSync() {
    if (this.ready && this.account)
      void this.sync()
  }

  /** 同一时间仅运行一次云同步。失败保留脏记录，下次启动或联网时再次发送。 */
  sync(): Promise<void> {
    if (this.syncJob)
      return this.syncJob
    this.syncJob = this.queueCloud(async (cloud) => {
      const account: Account | null = this.data.account
      if (!account)
        return
      const scope = this.scope
      this.syncing = true
      try {
        const result = await cloud.synchronize(this.syncSettings, account, this.library)
        await this.commit((device) => {
          this.verifyScope(device, scope)
          return updateLibrary(device, library => ({
            notes: mergeSyncedNotes(library.notes, result.notes, account.userId),
            platformConfig: result.platforms ? mergePlatformConfigRows(library.platformConfig, result.platforms) : library.platformConfig,
            syncedAt: Date.now(),
          }))
        })
        this.syncError = result.platformError
      }
      catch (error) {
        this.syncError = errorText(error, 'android.sync.syncFailed')
        // 刷新令牌明确失效时，框架已清除凭据。离线失败继续保留当前账号资料。
        if (!await cloud.hasCredentials().catch(() => true)) {
          await this.commit(device => ({ ...device, account: null })).catch(() => {})
          this.syncError = errorText(new AppError('android.sync.sessionExpired'), 'android.sync.syncFailed')
        }
      }
      finally {
        this.syncing = false
      }
    }).finally(() => { this.syncJob = undefined })
    return this.syncJob
  }
}
