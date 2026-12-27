import type { HaiError, HaiResult } from '@h-ai/core'
import type { Account, Library, SyncSettings } from './library'
import { apiClient } from '@h-ai/api-client'
import { capacitor } from '@h-ai/capacitor'
import { core } from '@h-ai/core'
import { noteRowSchema, syncContract } from 'ai-ask-contract'
import { i18n } from 'ai-ask-shared/i18n'
import { logger } from 'ai-ask-shared/logger'
import { synchronizeNoteRows } from 'ai-ask-shared/note-sync'
import { synchronizePlatformRows } from 'ai-ask-shared/platform-config-sync'
import { isSupabasePublishableKey } from 'ai-ask-shared/supabase-config'
import { SupabaseSync, SupabaseSyncError } from 'ai-ask-shared/supabase-sync'
import { MOBILE } from './constants'

/** 显示可定位的本地化错误。 */
export class AppError extends Error {
  constructor(readonly key: string) { super(key) }
}

class ServiceError extends Error {
  constructor(readonly failure: HaiError) { super(failure.message) }
}

export function getData<T>(result: HaiResult<T>): T {
  if (!result.success)
    throw new ServiceError(result.error)
  return result.data
}

/** 只展示框架已经对外公布的服务错误，日志不记录请求内容。 */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof AppError)
    return i18n.t(error.key)
  if (error instanceof SupabaseSyncError && error.code === 'confirmation_disabled')
    return i18n.t('desktopNotes.auth.confirmationDisabled')
  if (error instanceof SupabaseSyncError && error.code === 'email_not_confirmed')
    return i18n.t('android.sync.confirmEmail')
  if (error instanceof ServiceError) {
    const { failure } = error
    if (failure.cause && typeof failure.cause === 'object' && 'code' in failure.cause && failure.cause.code === 'PGRST205')
      return i18n.t('android.sync.platformSchemaMissing')
    const message = (failure.httpStatus ?? 500) >= 500 ? i18n.t(fallback) : failure.message
    return core.error.formatMessage({ message, traceId: failure.traceId })
  }
  return i18n.t(fallback)
}

export function normalizeServer(value: string): string {
  if (!value.trim())
    return ''
  try {
    const url = new URL(value.trim())
    const loopback = ['localhost', '127.0.0.1'].includes(url.hostname)
    if ((url.protocol === 'https:' || (loopback && url.protocol === 'http:'))
      && !url.username && !url.password && !url.search && !url.hash) {
      return url.toString().replace(/\/+$/, '')
    }
  }
  catch {
    // 无法解析的地址走同一界面反馈。
  }
  throw new AppError('android.sync.invalidServer')
}

/** 校验项目 URL 和公开密钥。开发时支持通过 adb reverse 连接本机实例。 */
export function validateSettings(settings: SyncSettings): SyncSettings {
  const server = normalizeServer(settings.server)
  if (settings.provider === 'hai')
    return { ...settings, server, publicKey: '' }
  const publicKey = settings.publicKey.trim()
  if (server && new URL(server).pathname !== '/')
    throw new AppError('android.sync.invalidSupabaseUrl')
  if (server && !isSupabasePublishableKey(publicKey))
    throw new AppError('android.sync.invalidPublicKey')
  return { ...settings, server, publicKey: server ? publicKey : '' }
}

function createClient() {
  return apiClient.create(syncContract)
}

/** 凭据只供当前内置服务使用。 */
export class CloudService {
  private readonly storage = capacitor.isNative() ? capacitor.createTokenStorage() : apiClient.tokenStorage.memory()
  private connection?: { server: string, client: ReturnType<typeof createClient> }
  private supabase?: { server: string, publicKey: string, client: SupabaseSync }

  private supabaseClient(settings: SyncSettings) {
    const { server, publicKey } = validateSettings(settings)
    if (!server)
      throw new AppError('android.sync.serverRequired')
    if (this.supabase?.server !== server || this.supabase.publicKey !== publicKey)
      this.supabase = { server, publicKey, client: new SupabaseSync(server, publicKey, this.storage) }
    return this.supabase.client
  }

  async connect(server: string) {
    if (!server)
      throw new AppError('android.sync.serverRequired')
    if (this.connection?.server !== server) {
      await this.connection?.client.close()
      this.connection = undefined
      const client = createClient()
      getData(await client.init({
        baseUrl: server,
        clientName: MOBILE.clientName,
        timeout: MOBILE.requestTimeoutMs,
        auth: { terminalType: 'app', storage: this.storage },
      }))
      this.connection = { server, client }
    }
    // 保留普通对象，避免 typed client 的动态代理被 Promise 当成 thenable。
    return this.connection
  }

  async clearCredentials(): Promise<void> {
    await this.storage.clear()
  }

  async hasCredentials(): Promise<boolean> {
    return Boolean(await this.storage.getAccessToken() || await this.storage.getRefreshToken())
  }

  watcher(settings: SyncSettings, userId: string) {
    if (settings.provider === 'supabase') {
      const client = this.supabaseClient(settings)
      return (change: () => void, state: (connected: boolean) => void) => client.watchChanges(userId, change, state)
    }
  }

  /** 由当前同步后端向账号邮箱发送重置邮件，无需本机登录。 */
  async resetPassword(settings: SyncSettings, email: string): Promise<void> {
    if (settings.provider === 'supabase')
      return this.supabaseClient(settings).resetPassword(email)
    const { client } = await this.connect(settings.server)
    getData(await apiClient.createAuthActions(client).requestPasswordReset(email))
  }

  async authenticate(settings: SyncSettings, email: string, password: string, register: boolean): Promise<Account> {
    if (settings.provider === 'supabase') {
      const user = await this.supabaseClient(settings).authenticate(email, password, register)
      return { userId: user.id, email: user.email ?? email }
    }
    const { client } = await this.connect(settings.server)
    const actions = apiClient.createAuthActions(client)
    const response = await (register
      ? actions.register({ username: email, email, password })
      : actions.login({ identifier: email, password })).catch(async (error: unknown) => {
      await client.auth.clear()
      throw error
    })
    const data = getData(response)
    if ('bindingRequired' in data)
      throw new AppError('desktopNotes.auth.bindingRequired')
    const { user } = data
    return { userId: user.id, email: user.email ?? email }
  }

  async signOut(settings: SyncSettings): Promise<void> {
    try {
      if (settings.server && await this.hasCredentials()) {
        if (settings.provider === 'supabase') {
          if (await this.supabaseClient(settings).signOut())
            logger.warn('Supabase logout request failed; device credentials were cleared')
          return
        }
        const { client } = await this.connect(settings.server)
        getData(await client.iam.auth.logout({}))
      }
    }
    catch {
      logger.warn('Cloud logout request failed; clearing device credentials')
    }
    finally {
      await this.storage.clear()
      await this.connection?.client.close()
      this.connection = undefined
      this.supabase = undefined
    }
  }

  private async verifiedClient(settings: SyncSettings) {
    if (settings.provider === 'supabase') {
      const supabase = this.supabaseClient(settings)
      const { id } = await supabase.currentUser()
      return { id, client: supabase.forUser(id) }
    }
    const { client } = await this.connect(settings.server)
    const { id } = getData(await client.iam.auth.currentUser())
    return { id, client }
  }

  async synchronize(settings: SyncSettings, owner: Account, library: Library) {
    const { id, client } = await this.verifiedClient(settings)
    if (id !== owner.userId) {
      await this.signOut(settings)
      throw new AppError('android.sync.sessionExpired')
    }

    const pendingNotes = library.notes.filter(note => note.dirty).map(note => ({ row: noteRowSchema.parse({ ...note, user_id: id }), base: note.base }))
    const { rows: notes } = await synchronizeNoteRows(pendingNotes, id, async () => getData(await client.notes.list({})), async writes => getData(await client.notes.reconcile({ notes: writes })), title => i18n.format('desktopNotes.sync.conflictCopy', { title: title || i18n.t('desktopNotes.untitled') }))

    const pendingPlatforms = library.platformConfig.rows.filter(row => row.dirty)
    try {
      const platforms = await synchronizePlatformRows(pendingPlatforms, async changes => getData(await client.platforms.reconcile({ changes })))
      return { notes, platforms, platformError: '' }
    }
    catch (error) {
      // 旧 Supabase 项目可先同步已有便签表，平台配置失败时仍保留本地待上传记录。
      return { notes, platforms: null, platformError: errorText(error, 'android.sync.platformFailed') }
    }
  }
}
