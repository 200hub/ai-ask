import type { TokenStorage } from '@h-ai/api-client'
import type { Session } from '@supabase/supabase-js'
import type { PlatformConfigRow, SyncedNoteRow } from 'ai-ask-contract'
import { core, HaiCommonError } from '@h-ai/core'
import { createClient } from '@supabase/supabase-js'
import { noteRowSchema, platformConfigRowSchema } from 'ai-ask-contract'
import { isSupabasePublishableKey } from './supabase-config'

type StoredNote = Omit<SyncedNoteRow, 'bounds'> & { bounds: SyncedNoteRow['bounds'] | null }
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

function responseFailure(error: unknown) {
  return core.err(HaiCommonError.API_ERROR, 'Supabase sync failed', {
    code: error instanceof SupabaseSyncError ? error.code : 'invalid_response',
  })
}

/** 复用现有便签行格式与终端安全凭据库，以 Supabase Auth 和 RLS 表作为同步后端。 */
export class SupabaseSync {
  private readonly client
  private persisted: { access: string, refresh: string } | null = null
  private sessionQueue = Promise.resolve()

  constructor(url: string, publicKey: string, private readonly storage: TokenStorage) {
    if (!isSupabasePublishableKey(publicKey))
      throw new SupabaseSyncError('invalid_public_key')
    this.client = createClient<SyncDatabase>(url, publicKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: {
        fetch: (request, init) => {
          const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
          const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
          return globalThis.fetch(request, { ...init, signal })
        },
      },
    })
  }

  private withSession<T>(action: () => Promise<T>): Promise<T> {
    const next = this.sessionQueue.then(action)
    this.sessionQueue = next.then(() => {}, () => {})
    return next
  }

  private async persist(session: Session) {
    const { access_token: access, refresh_token: refresh } = session
    if (this.persisted?.access === access && this.persisted.refresh === refresh)
      return
    try {
      await this.storage.setAccessToken(access)
      await this.storage.setRefreshToken(refresh)
      this.persisted = { access, refresh }
    }
    catch (error) {
      await this.storage.clear()
      this.persisted = null
      // 故障期间不能继续使用部分持久化的凭据。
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
      const credentials = { email, password }
      const { data, error } = await (register
        ? this.client.auth.signUp(credentials)
        : this.client.auth.signInWithPassword(credentials))
      checkError(error)
      const { user, session } = data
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

  /** 读取现有 desktop_notes 记录，包括已删除标记。旧记录的窗口位置由共享 Schema 丢弃。 */
  private async listNotes(userId: string): Promise<SyncedNoteRow[]> {
    const rows = await readPages<StoredNote>((after) => {
      const query = this.client.from('desktop_notes').select('*', { count: 'exact' }).eq('user_id', userId).order('id').limit(READ_PAGE_SIZE)
      return after === undefined ? query : query.gt('id', after)
    })
    return rows.map(row => noteRowSchema.parse({ ...row, bounds: row.bounds ?? {} }))
  }

  private async syncPlatforms(userId: string, changes: readonly PlatformConfigRow[]): Promise<PlatformConfigRow[]> {
    if (changes.length) {
      const rows = changes.map(({ id, settings, updatedAt }) => ({ user_id: userId, id, updated_at: updatedAt, settings }))
      checkError((await this.client.from('ai_ask_platform_configs').upsert(rows, { onConflict: 'user_id,id' })).error)
    }
    const rows = await readPages<StoredPlatform>((after) => {
      const query = this.client.from('ai_ask_platform_configs').select('*', { count: 'exact' }).eq('user_id', userId).order('id').limit(READ_PAGE_SIZE)
      return after === undefined ? query : query.gt('id', after)
    })
    return rows.map(({ id, updated_at: updatedAt, settings }) => platformConfigRowSchema.parse({ id, updatedAt, settings }))
  }

  /** 绑定已验证账号，覆写客户端传入 owner，沿用应用已有的 HaiResult 同步边界。 */
  forUser(userId: string) {
    return {
      notes: {
        list: async (_input: object) => {
          try {
            return core.ok(await this.listNotes(userId))
          }
          catch (error) {
            return responseFailure(error)
          }
        },
        push: async ({ notes }: { notes: SyncedNoteRow[] }) => {
          try {
            if (notes.length) {
              const rows = notes.map(note => noteRowSchema.parse({ ...note, user_id: userId }))
              checkError((await this.client.from('desktop_notes').upsert(rows, { onConflict: 'user_id,id' })).error)
            }
            return core.ok(await this.listNotes(userId))
          }
          catch (error) {
            return responseFailure(error)
          }
        },
      },
      platforms: {
        sync: async ({ changes }: { changes: PlatformConfigRow[] }) => {
          try {
            return core.ok(await this.syncPlatforms(userId, changes))
          }
          catch (error) {
            return responseFailure(error)
          }
        },
      },
    }
  }
}
