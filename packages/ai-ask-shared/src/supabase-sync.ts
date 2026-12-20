import type { TokenStorage } from '@h-ai/api-client'
import type { Session } from '@supabase/supabase-js'
import type { GuardedNoteWrite, GuardedPlatformWrite, PlatformConfigRow, SyncedNoteRow } from 'ai-ask-contract'
import { core, HaiCommonError } from '@h-ai/core'
import { createClient } from '@supabase/supabase-js'
import { noteRowSchema, platformConfigRowSchema } from 'ai-ask-contract'
import { isSupabasePublishableKey } from './supabase-config'

type StoredNote = Omit<SyncedNoteRow, 'bounds'> & { bounds: SyncedNoteRow['bounds'] | null }
interface SessionStorage extends TokenStorage {
  /** 支持成对写入的平台在同一次安全存储操作中替换凭据。 */
  setTokens?: (tokens: { accessToken: string, refreshToken: string }) => Promise<void>
}
/* eslint-disable ts/consistent-type-definitions -- Supabase 的泛型需要类型别名的隐式索引签名。 */
type StoredPlatform = { user_id: string, id: string, updated_at: number, settings: PlatformConfigRow['settings'] }
type Table<Row> = { Row: Row, Insert: Row, Update: Partial<Row>, Relationships: [] }
type SyncDatabase = {
  public: {
    Tables: { desktop_notes: Table<StoredNote>, ai_ask_platform_configs: Table<StoredPlatform> }
    Views: Record<never, never>
    Functions: Record<never, never>
  }
}
/* eslint-enable ts/consistent-type-definitions */

const READ_PAGE_SIZE = 500
const REQUEST_TIMEOUT_MS = 15_000
const EXPIRED_SESSION_CODES = ['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'bad_jwt', 'user_not_found']

/** Supabase 错误保留可识别的错误码，避免向 UI 或日志传递 SQL 和响应正文。 */
export class SupabaseSyncError extends Error {
  constructor(readonly code: string, message = 'Supabase request failed') { super(message) }
}

/** 两端共用密码重置的投递和限流提示，服务响应不包含账号是否存在的信息。 */
export function passwordResetErrorKey(error: SupabaseSyncError) {
  switch (error.code) {
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return 'desktopNotes.auth.resetRateLimited'
    case 'email_address_not_authorized':
    case 'email_provider_disabled':
      return 'desktopNotes.auth.resetMailUnavailable'
    default:
      return 'desktopNotes.auth.resetFailed'
  }
}

function checkError(error: { code?: string, name?: string } | null): void {
  if (error) {
    const code = error.name === 'AuthSessionMissingError' ? 'session_not_found' : (error.code ?? 'request_failed')
    throw new SupabaseSyncError(code)
  }
}

/** 服务端可以截短客户端请求的页。按当前游标之后的总数判断结束，取不到计数时读到空页为止。 */
async function readPages<T extends { id: string }>(page: (after?: string) => PromiseLike<{
  data: T[] | null
  count: number | null
  error: { code?: string } | null
}>): Promise<T[]> {
  const rows: T[] = []
  let after: string | undefined
  for (;;) {
    const { data, count, error } = await page(after)
    checkError(error)
    if (!data)
      throw new SupabaseSyncError('invalid_response')
    rows.push(...data)
    if (!data.length || (count !== null && data.length >= count))
      return rows
    const last = data.at(-1)!.id
    if (last === after)
      throw new SupabaseSyncError('invalid_response')
    after = last
  }
}

async function syncResult<T>(request: Promise<T>) {
  try {
    return core.ok(await request)
  }
  catch (error) {
    return core.err(HaiCommonError.API_ERROR, 'Supabase sync failed', {
      code: error instanceof SupabaseSyncError ? error.code : 'invalid_response',
    })
  }
}

/** 复用现有便签行格式与终端安全凭据库，以 Supabase Auth 和 RLS 表作为同步后端。 */
export class SupabaseSync {
  private readonly client
  private persisted: { access: string, refresh: string } | null = null
  private sessionQueue = Promise.resolve()
  private watchId = 0

  constructor(private readonly url: string, private readonly publicKey: string, private readonly storage: SessionStorage) {
    if (!isSupabasePublishableKey(publicKey))
      throw new SupabaseSyncError('invalid_public_key')
    this.client = createClient<SyncDatabase>(url, publicKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      realtime: { disconnectOnEmptyChannelsAfterMs: 1000 },
      global: {
        fetch: (request, init) => {
          const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
          const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
          return globalThis.fetch(request, { ...init, signal })
        },
      },
    })
    // 用户查询、数据请求和订阅都可能刷新会话。刷新完成时就落盘，不能等后续请求成功。
    this.client.auth.onAuthStateChange((event, session) => {
      if (event === 'TOKEN_REFRESHED' && session && this.persisted)
        return this.persist(session, true)
    })
  }

  private withSession<T>(action: () => Promise<T>): Promise<T> {
    const next = this.sessionQueue.then(action)
    this.sessionQueue = next.then(() => {}, () => {})
    return next
  }

  private async persist(session: Session, duringRefresh = false) {
    const { access_token: access, refresh_token: refresh } = session
    if (this.persisted?.access === access && this.persisted.refresh === refresh)
      return
    try {
      if (this.storage.setTokens) {
        await this.storage.setTokens({ accessToken: access, refreshToken: refresh })
      }
      else {
        await this.storage.setRefreshToken(refresh)
        await this.storage.setAccessToken(access)
      }
      this.persisted = { access, refresh }
    }
    catch (error) {
      this.persisted = null
      await this.storage.clear()
      // 刷新回调内不能重入 Auth，否则退出时可能等待正在执行的刷新。
      if (duringRefresh)
        throw new SupabaseSyncError('credential_write_failed')
      await this.client.auth.signOut({ scope: 'local' }).catch(() => {})
      throw error
    }
  }

  private async restore() {
    if (this.persisted)
      return
    const access = await this.storage.getAccessToken()
    const refresh = await this.storage.getRefreshToken()
    if (!access || !refresh)
      throw new SupabaseSyncError('session_not_found')
    const { data, error } = await this.client.auth.setSession({ access_token: access, refresh_token: refresh })
    checkError(error)
    if (!data.session)
      throw new SupabaseSyncError('session_not_found')
    await this.persist(data.session)
  }

  authenticate(email: string, password: string, register: boolean) {
    return this.withSession(async () => {
      // 防止服务配置错误时创建未经邮箱验证的账号。
      if (register) {
        const settings = await fetch(new URL('/auth/v1/settings', this.url), {
          headers: { apikey: this.publicKey },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        if (!settings.ok || (await settings.json()).mailer_autoconfirm !== false)
          throw new SupabaseSyncError('confirmation_disabled')
      }
      const credentials = { email, password }
      const { data, error } = await (register
        ? this.client.auth.signUp(credentials)
        : this.client.auth.signInWithPassword(credentials))
      if (register && error?.code === 'email_exists')
        throw new SupabaseSyncError('user_already_exists')
      checkError(error)
      const { user, session } = data
      if (register && session) {
        await this.client.auth.signOut({ scope: 'local' })
        throw new SupabaseSyncError('confirmation_disabled')
      }
      // 开启邮箱确认时，重复注册可能返回 200 和空身份列表。邀请用户也可能为空，不能误判。
      if (register && Array.isArray(user?.identities) && user.identities.length === 0 && !user.invited_at)
        throw new SupabaseSyncError('user_already_exists')
      if (!user || !session)
        throw new SupabaseSyncError('email_not_confirmed', 'Confirm the email address and sign in')
      await this.persist(session)
      return { id: user.id, email: user.email }
    })
  }

  currentUser() {
    return this.withSession(async () => {
      try {
        await this.restore()
        const userResult = await this.client.auth.getUser()
        checkError(userResult.error)
        const sessionResult = await this.client.auth.getSession()
        checkError(sessionResult.error)
        const { user } = userResult.data
        const { session } = sessionResult.data
        if (!user || !session)
          throw new SupabaseSyncError('session_not_found')
        await this.persist(session)
        return { id: user.id, email: user.email }
      }
      catch (error) {
        if (error instanceof SupabaseSyncError && EXPIRED_SESSION_CODES.includes(error.code)) {
          await this.storage.clear()
          this.persisted = null
        }
        throw error
      }
    })
  }

  async signOut() {
    return this.withSession(async () => {
      let failure: unknown
      try {
        await this.restore()
        checkError((await this.client.auth.signOut({ scope: 'local' })).error)
      }
      catch (error) {
        failure = error
      }
      await this.storage.clear()
      this.persisted = null
      return failure
    })
  }

  async resetPassword(email: string) {
    checkError((await this.client.auth.resetPasswordForEmail(email)).error)
  }

  /** 通知只触发重新读取。内容始终经当前账号会话和 RLS 校验后合并。 */
  watchChanges(userId: string, onChange: () => void, onState: (connected: boolean) => void) {
    let active = true
    let remove: (() => void) | undefined
    void this.withSession(async () => {
      await this.restore()
      const { data, error } = await this.client.auth.getSession()
      checkError(error)
      if (!active || data.session?.user.id !== userId)
        return
      await this.client.realtime.setAuth(data.session.access_token)
      if (!active)
        return
      // WebSocket 加入成功时复制槽可能尚未就绪，必须确认数据库订阅后再放缓轮询。
      // 快速切回前台时，上一个频道可能还在异步退订，不能复用它。
      const channel = this.client.channel(`ai-ask-sync:${++this.watchId}`, {
        config: { postgres_changes_options: { wait: true } },
      })
      for (const table of ['desktop_notes', 'ai_ask_platform_configs']) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: `user_id=eq.${userId}` }, () => {
          if (active)
            onChange()
        })
      }
      remove = () => {
        void this.client.removeChannel(channel).catch(() => {})
      }
      channel.subscribe((status) => {
        if (active) {
          onState(status === 'SUBSCRIBED')
          if (status === 'SUBSCRIBED')
            onChange()
        }
      })
    }).catch(() => {
      if (active)
        onState(false)
    })
    return () => {
      active = false
      remove?.()
    }
  }

  private async reconcileNotes(userId: string, writes: GuardedNoteWrite[]) {
    const creates = writes.filter(row => row.expected_updated_at === null).map(row => noteRowSchema.parse({ ...row, user_id: userId }))
    if (creates.length)
      checkError((await this.client.from('desktop_notes').upsert(creates, { onConflict: 'user_id,id', ignoreDuplicates: true })).error)
    const updates = writes.filter(row => row.expected_updated_at !== null)
    // PostgREST 的版本条件与写入在同一 SQL 语句内判定。限制并发以免离线积压耗尽连接。
    for (let i = 0; i < updates.length; i += 8) {
      await Promise.all(updates.slice(i, i + 8).map(async (row) => {
        const value = noteRowSchema.parse({ ...row, user_id: userId })
        const result = await this.client.from('desktop_notes').update(value).eq('user_id', userId).eq('id', row.id).eq('updated_at', row.expected_updated_at!).is('deleted_at', null)
        checkError(result.error)
      }))
    }
    return this.listNotes(userId)
  }

  /** 读取现有 desktop_notes 记录，包括已删除标记。旧记录的窗口位置由共享 Schema 丢弃。 */
  private async listNotes(userId: string): Promise<SyncedNoteRow[]> {
    const rows = await readPages<StoredNote>((after) => {
      const query = this.client.from('desktop_notes').select('*', { count: 'exact' }).eq('user_id', userId).order('id').limit(READ_PAGE_SIZE)
      return after === undefined ? query : query.gt('id', after)
    })
    return rows.map(row => noteRowSchema.parse({ ...row, bounds: row.bounds ?? {} }))
  }

  private async listPlatforms(userId: string): Promise<PlatformConfigRow[]> {
    const rows = await readPages<StoredPlatform>((after) => {
      const query = this.client.from('ai_ask_platform_configs').select('*', { count: 'exact' }).eq('user_id', userId).order('id').limit(READ_PAGE_SIZE)
      return after === undefined ? query : query.gt('id', after)
    })
    return rows.map(({ id, updated_at: updatedAt, settings }) => platformConfigRowSchema.parse({ id, updatedAt, settings }))
  }

  private async reconcilePlatforms(userId: string, changes: GuardedPlatformWrite[]) {
    const inserts = changes.filter(row => row.expectedUpdatedAt === null).map(row => ({ user_id: userId, id: row.id, updated_at: row.updatedAt, settings: row.settings }))
    if (inserts.length)
      checkError((await this.client.from('ai_ask_platform_configs').upsert(inserts, { onConflict: 'user_id,id', ignoreDuplicates: true })).error)
    const updates = changes.filter(row => row.expectedUpdatedAt !== null)
    for (let i = 0; i < updates.length; i += 8) {
      const results = await Promise.all(updates.slice(i, i + 8).map(row => this.client.from('ai_ask_platform_configs')
        .update({ updated_at: row.updatedAt, settings: row.settings })
        .eq('user_id', userId)
        .eq('id', row.id)
        .eq('updated_at', row.expectedUpdatedAt!)
        .not('settings', 'is', null)))
      results.forEach(result => checkError(result.error))
    }
    return this.listPlatforms(userId)
  }

  /** 绑定已验证账号，覆写客户端传入 owner，沿用应用已有的 HaiResult 同步边界。 */
  forUser(userId: string) {
    return {
      notes: {
        reconcile: ({ notes }: { notes: GuardedNoteWrite[] }) => syncResult(this.reconcileNotes(userId, notes)),
        list: (_input: object) => syncResult(this.listNotes(userId)),
      },
      platforms: {
        reconcile: ({ changes }: { changes: GuardedPlatformWrite[] }) => syncResult(this.reconcilePlatforms(userId, changes)),
      },
    }
  }
}
