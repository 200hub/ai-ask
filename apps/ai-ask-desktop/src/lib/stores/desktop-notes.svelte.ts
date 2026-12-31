/**
 * 桌面便签状态管理
 *
 * 说明：
 * - 主窗口负责调用窗口相关命令，恢复/隐藏所有便签窗口。
 * - 便签窗口本身也会复用该 store 读取同一份持久化数据，用于编辑单个便签。
 * - 便签窗口仅提交修改字段，由原生命令在同一存储事务内更新。
 * - 主窗口通过 Hai Framework 同步便签，其他窗口只读写本地存储。
 */
import type {
  DesktopNote,
  DesktopNoteBounds,
  DesktopNoteKind,
  DesktopNotePatch,
  DesktopNotesSyncResult,
} from '$lib/types/desktop-note'
import type { CloudSessionInfo } from '$lib/utils/cloud-auth'
import type { platformsStore } from './platforms.svelte'
import { configStore } from '$lib/stores/config.svelte'
import {
  signOut as cloudSignOut,
  getSessionInfo,
  isCloudSyncAvailable,
  normalizeCloudServerUrl,
  onAuthStateChange,
  signInWithEmail,
  signUpWithEmail,
} from '$lib/utils/cloud-auth'

import { DESKTOP_NOTES, HAI_SYNC } from '$lib/utils/constants'
import {
  createDefaultDesktopNoteBounds,
  desktopNoteBoundsEqual,
  isDesktopNoteBoundsUsable,
  isDesktopNotePositionSane,
  normalizeDesktopNoteBounds,
  normalizeStoredDesktopNoteBounds,
} from '$lib/utils/desktop-note-bounds'
import { logger } from '$lib/utils/logger'
import {
  noteToRow,
  performFullSync,
  rebaseDesktopEdit,
  subscribeToChanges,
} from '$lib/utils/notes-sync'
import { deleteNoteBounds, deleteNoteTodoPreferences, getDesktopNotes, loadNoteBounds, saveDesktopNotePatches, saveNoteBounds, watchDesktopNotes, watchPendingPlatformConfigs } from '$lib/utils/storage'
import { core } from '@h-ai/core'
import { invoke } from '@tauri-apps/api/core'
import { NOTE_SYNC_LIMITS } from 'ai-ask-contract'
import { i18n } from 'ai-ask-shared/i18n'
import { SvelteMap } from 'svelte/reactivity'

function createEmptyNote(index: number, kind: DesktopNoteKind): DesktopNote {
  const now = Date.now()
  return {
    id: core.id.uuid(),
    title: '',
    content: '',
    ...(kind === 'todo' ? { kind } : {}),
    color: DESKTOP_NOTES.DEFAULT_COLOR,
    visible: true,
    bounds: createDefaultDesktopNoteBounds(index),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    sync: {
      dirty: true,
      lastSyncedAt: null,
    },
  }
}

/** 保留开始编辑时的原文。副本只传元数据，原生层冲突时再填入最新的待写正文。 */
function documentEdit(note: DesktopNote, title = note.title, ownerId = note.sync.ownerId): NonNullable<DesktopNotePatch['edit']> {
  const copy = createEmptyNote(0, note.kind ?? 'markdown')
  copy.visible = false
  copy.color = note.color
  copy.sync.ownerId = ownerId
  copy.title = i18n.format('desktopNotes.sync.conflictCopy', {
    title: title || i18n.t('desktopNotes.untitled'),
  }).slice(0, NOTE_SYNC_LIMITS.MAX_TITLE_LENGTH)
  return { content: note.content, title: note.title, ownerId, copy }
}

/**
 * 获取指定便签打开时应该使用的有效 bounds（逻辑像素）。
 *
 * 优先级：
 * 1. per-note key 中最新保存的 bounds（便签窗口拖拽/改大小后的全权威来源）
 * 2. 内存中的 note.bounds（可能来自列表同步，但在主窗口中常常是陈旧值）
 * 3. 默认 bounds（仅当 1/2 都无效时，防止位置丢失使便签无法打开）
 */
async function resolveOpenBounds(noteId: string, inMemory: DesktopNoteBounds): Promise<DesktopNoteBounds> {
  const saved = await loadNoteBounds(noteId)
  if (isDesktopNoteBoundsUsable(saved)) {
    return saved
  }
  if (isDesktopNoteBoundsUsable(inMemory)) {
    return inMemory
  }
  logger.warn('No valid bounds found for note, falling back to default', { noteId })
  return createDefaultDesktopNoteBounds()
}

class DesktopNotesStore {
  notes = $state<DesktopNote[]>([])
  initialized = $state(false)
  flushKnowledge?: () => Promise<void>
  syncing = $state(false)
  /** Hai Framework 认证会话信息 */
  session = $state<CloudSessionInfo>({ authenticated: false, email: null, userId: null })
  private credentialsMissing = $state(false)
  private sessionResolved = $state(false)
  private sessionUnavailable = $state(false)
  authPending = $state(false)
  authError = $state<string | null>(null)
  syncError = $state<string | null>(null)
  conflictNoteId = $state<string>()
  persistFailed = $state(false)
  platformSyncFailed = $state(false)

  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private autoSyncTimer: ReturnType<typeof setTimeout> | null = null
  private autoSyncActive: Promise<void> | null = null
  private autoSyncRequested = false
  private cloudChangeActive: Promise<void> | null = null
  private pendingUpdates = new Map<string, DesktopNotePatch>()
  private writes = Promise.resolve()
  private syncQueue = Promise.resolve()
  private queuedSyncs = 0
  private signingOut = $state(false)
  private cloudSuspended = $state(false)
  private reading?: Promise<void>
  private readRequested = false
  private editRevision = 0
  private noteEditRevisions = new Map<string, number>()
  private localGeneration = 0
  private platformGeneration = 0
  private unsubscribeLocal: (() => void) | null = null
  private platformStore?: typeof platformsStore
  private unsubscribePlatformChanges?: () => void
  private localRefreshQueue = Promise.resolve()
  /** 云端变更取消订阅函数 */
  private unsubscribeChanges: (() => void) | null = null
  private changesOwner?: string
  /** Auth 状态变化取消订阅函数 */
  private unsubscribeAuth: (() => void) | null = null

  private canSync() {
    return configStore.config.desktopNotesSyncEnabled && this.session.authenticated
      && !this.signingOut && !this.cloudSuspended
  }

  /** 只在确认缺失登录凭据后提示，网络异常仍由自动重试处理。 */
  get signInRequired(): boolean {
    return configStore.config.desktopNotesSyncEnabled && this.credentialsMissing && !this.session.authenticated
  }

  private clearAutoSyncTimer() {
    if (this.autoSyncTimer) {
      clearTimeout(this.autoSyncTimer)
      this.autoSyncTimer = null
    }
  }

  /** 活跃（未软删除）便签 */
  get activeNotes(): DesktopNote[] {
    return this.notes.filter(note => note.deletedAt === null)
  }

  /** 当前服务和账号尚未确认的便签，含删除标记。 @example desktopNotesStore.hasPendingNotes */
  get hasPendingNotes(): boolean {
    if (!this.session.authenticated || !this.session.userId)
      return false
    const ownerId = this.getSyncOwnerId()
    return this.notes.some(note => note.sync.dirty && (note.kind === 'todo' || configStore.config.knowledgeSyncEnabled !== false) && (!note.sync.ownerId || note.sync.ownerId === ownerId))
  }

  /** 可见便签 */
  get visibleNotes(): DesktopNote[] {
    return this.activeNotes.filter(note => note.visible)
  }

  /** undefined 表示切换中，null 仅代表未归属的本机便签。 */
  get displayOwner(): string | null | undefined {
    if (!this.sessionResolved || this.authPending || this.signingOut || this.cloudSuspended || !this.initialized)
      return undefined
    return this.session.authenticated ? (this.session.userId ? this.getSyncOwnerId() : undefined) : null
  }

  /** 首次核验账号时先等待结果。断网无法核验时仅开放未归属的本机便签。 */
  get quickNotesOwner() {
    if (this.sessionUnavailable && !this.sessionResolved && this.initialized && !this.authPending && !this.cloudSuspended)
      return null
    return this.displayOwner
  }

  // ==================== 初始化 ====================

  private getSyncOwnerId(): string {
    if (!this.session.authenticated || !this.session.userId) {
      throw new Error('Not authenticated')
    }
    return `${normalizeCloudServerUrl(HAI_SYNC.DEFAULT_SERVER_URL)}#${this.session.userId}`
  }

  private async claimUnownedNotes(ownerId: string) {
    await this.flushPersist()
    const notes = await getDesktopNotes()
    const claims = notes.filter(note => !note.sync.ownerId).map(note => ({
      noteId: note.id,
      updates: { sync: { ownerId, dirty: true, lastSyncedAt: null } },
      ...(note.deletedAt !== null ? { ifUnchanged: { updatedAt: note.updatedAt } } : {}),
    }))
    if (claims.length) {
      await saveDesktopNotePatches(claims)
    }
  }

  /** 主窗口汇总所有便签窗口的本地提交，统一执行云同步。 */
  async startLocalChangeListener(onFailure?: () => void) {
    this.cloudSuspended = false
    const generation = ++this.localGeneration
    this.unsubscribeLocal?.()
    this.unsubscribeLocal = null
    const stop = await watchDesktopNotes(() => {
      this.localRefreshQueue = this.localRefreshQueue.then(async () => {
        if (generation !== this.localGeneration)
          return
        await this.init(true)
        if (this.canSync() && this.hasPendingNotes)
          this.queueAutoSync()
      }).catch((error) => {
        logger.warn('Failed to refresh locally changed desktop notes', error)
        if (generation === this.localGeneration)
          onFailure?.()
      })
    }, { includeBounds: false })
    if (generation === this.localGeneration)
      this.unsubscribeLocal = stop
    else
      stop()
  }

  async startPlatformSync(store: typeof platformsStore) {
    this.platformStore = store
    const generation = ++this.platformGeneration
    this.unsubscribePlatformChanges?.()
    this.unsubscribePlatformChanges = undefined
    const stop = await watchPendingPlatformConfigs(() => {
      if (this.canSync())
        this.queueAutoSync()
    })
    if (generation === this.platformGeneration)
      this.unsubscribePlatformChanges = stop
    else
      stop()
  }

  /** 主窗口卸载时释放订阅，晚到的注册结果也必须立即退订。 @example desktopNotesStore.stopListeners() */
  stopListeners() {
    this.suspendCloudActivity()
    this.localGeneration++
    this.platformGeneration++
    this.unsubscribeLocal?.()
    this.unsubscribeLocal = null
    this.unsubscribePlatformChanges?.()
    this.unsubscribePlatformChanges = undefined
    this.unsubscribeAuth?.()
    this.unsubscribeAuth = null
  }

  init(force = false): Promise<void> {
    if (this.reading) {
      this.readRequested ||= force
      return this.reading
    }
    if (this.initialized && !force)
      return Promise.resolve()
    this.reading = this.refreshNotes()
    return this.reading
  }

  /** 同一份落盘结果可能同时触发存储监听和同步回执。打开窗口前必须等最后一次读取完成。 */
  private async refreshNotes() {
    try {
      do {
        this.readRequested = false
        await this.readStoredNotes()
      } while (this.readRequested)
    }
    finally {
      this.reading = undefined
    }
  }

  private async readStoredNotes() {
    const editRevision = this.editRevision
    // 原生写失败会回滚缓存并通知监听器。此时只允许新编辑或显式重试再次写入。
    await this.writes
    if (this.persistFailed && this.pendingUpdates.size)
      throw new Error('Desktop note edits await a save retry')
    await this.flushPersist()
    const notes = await getDesktopNotes()

    // 合并 per-note bounds：每个便签窗口独立写自己的 bounds key，
    // 启动时读回并覆盖 notes 数组中可能过期的 bounds，避免竞态导致位置丢失。
    const layouts = notes.length > 8
      ? await invoke<Record<string, unknown>>('note_window_bounds', { ids: notes.filter(note => !note.deletedAt).map(note => note.id) })
      : null
    const mergedNotes = await Promise.all(
      notes.map(async (note) => {
        const savedBounds = layouts ? normalizeStoredDesktopNoteBounds(layouts[note.id]) : await loadNoteBounds(note.id)
        return savedBounds ? { ...note, bounds: savedBounds } : note
      }),
    )

    if (!this.readRequested) {
      const current = new SvelteMap(this.notes.map(note => [note.id, note]))
      this.notes = mergedNotes.map((stored) => {
        const local = current.get(stored.id)
        current.delete(stored.id)
        // 读操作可能晚于新编辑落盘完成，写队列排空后仍需保护本次读取期间的新版本。
        const editedDuringRead = (this.noteEditRevisions.get(stored.id) ?? 0) > editRevision
        const note = local && editedDuringRead && stored.deletedAt === null && local.updatedAt > stored.updatedAt ? local : stored
        const pending = this.pendingUpdates.get(note.id)?.updates
        return pending ? { ...note, ...pending, sync: { ...note.sync, ...pending.sync } } : note
      })
      // 只补回本次读取期间新建的记录。已回滚、在存储中不存在的记录不能继续显示。
      for (const note of current.values()) {
        if ((this.noteEditRevisions.get(note.id) ?? 0) > editRevision || this.pendingUpdates.has(note.id))
          this.notes.push(note)
      }
      this.initialized = true
    }
  }

  /**
   * 刷新 Hai Framework 认证会话
   */
  async refreshSession() {
    const refreshing = this.syncQueue.then(async () => {
      if (!isCloudSyncAvailable()) {
        this.credentialsMissing = false
        this.sessionResolved = true
        this.session = { authenticated: false, email: null, userId: null }
        this.stopChanges()
        await this.platformStore?.releaseSyncProfile()
        return
      }
      try {
        this.session = await getSessionInfo()
        this.sessionResolved = true
        this.credentialsMissing = !this.session.authenticated
        await this.platformStore?.releaseSyncProfile(this.session.authenticated ? this.getSyncOwnerId() : undefined)
        if (this.canSync())
          this.startChanges()
        else
          this.stopChanges()
      }
      catch (error) {
        logger.warn('Failed to refresh Hai Framework session', error)
        this.sessionUnavailable = true
        this.startChanges(true)
      }
    })
    this.syncQueue = refreshing.then(() => {}, () => {})
    await refreshing
  }

  /**
   * 启动 Hai Framework Auth 状态监听
   *
   * 登录、注册、Token 刷新等事件均由此回调统一处理，
   * 包括调度同步和清理云端变更订阅。
   * 登录成功后共用同一防抖同步入口。
   */
  startAuthListener() {
    this.unsubscribeAuth?.()
    this.unsubscribeAuth = onAuthStateChange((_event, session) => {
      this.sessionResolved = true
      this.credentialsMissing = !session?.user
      this.session = {
        authenticated: !!session?.user,
        email: session?.user?.email ?? null,
        userId: session?.user?.id ?? null,
      }

      if (this.canSync()) {
        this.startChanges()
        this.queueAutoSync()
      }

      // 退出登录后清理云端变更订阅
      if (!session?.user) {
        this.stopChanges()
      }
    })
  }

  // ==================== 持久化 ====================

  private queuePersist(note: DesktopNote, updates: DesktopNotePatch['updates']) {
    const noteId = note.id
    this.noteEditRevisions.set(noteId, ++this.editRevision)
    const queued = this.pendingUpdates.get(noteId)
    const editing = updates.content !== undefined
    this.pendingUpdates.set(noteId, {
      noteId,
      edit: queued?.edit ?? (editing ? documentEdit(note, updates.title) : undefined),
      updates: {
        ...queued?.updates,
        ...updates,
        sync: { ...queued?.updates.sync, ...updates.sync },
      },
    })
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
    }
    this.saveTimer = setTimeout(() => {
      void this.flushPersist().catch(error => logger.error('Failed to persist desktop note updates', error))
    }, DESKTOP_NOTES.SAVE_DEBOUNCE_MS)
  }

  private flushPersist() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }

    const write = this.writes.then(async () => {
      // 原生写入期间仍可接收新编辑；退出回执必须等全部已接收修改落盘。
      while (this.pendingUpdates.size) {
        const pending = this.pendingUpdates
        this.pendingUpdates = new Map()
        try {
          const conflicts = await saveDesktopNotePatches([...pending.values()])
          this.persistFailed = false
          if (conflicts?.length)
            this.conflictNoteId = conflicts[0]
        }
        catch (error) {
          this.persistFailed = true
          for (const [noteId, { updates, edit }] of pending) {
            const latest = this.pendingUpdates.get(noteId)
            this.pendingUpdates.set(noteId, {
              noteId,
              edit: edit ?? latest?.edit,
              updates: {
                ...updates,
                ...latest?.updates,
                sync: { ...updates.sync, ...latest?.updates.sync, base: updates.sync?.base ?? latest?.updates.sync?.base },
              },
            })
          }
          throw error
        }
      }
    })
    this.writes = write.catch(() => {})
    return write
  }

  /**
   * 刷新待持久化队列（公开方法，供便签窗口在 app exit 时调用）
   */
  async flushPersistPublic() {
    await this.flushPersist()
  }

  // ==================== CRUD ====================

  getNoteById(noteId: string): DesktopNote | null {
    return this.notes.find(note => note.id === noteId) ?? null
  }

  /** 快速记一次写入正文与窗口显隐，防止同步到短暂的空白桌面便签。 */
  async createNote(kind: DesktopNoteKind = 'markdown', initial?: Pick<DesktopNote, 'title' | 'content' | 'visible'> & { ownerId?: string }): Promise<DesktopNote> {
    await this.init(true)
    const note = createEmptyNote(this.activeNotes.length, kind)
    if (initial) {
      note.title = initial.title
      note.content = initial.content
      note.visible = initial.visible
      if (initial.ownerId)
        note.sync.ownerId = initial.ownerId
    }
    if (this.session.authenticated) {
      note.sync.ownerId = this.getSyncOwnerId()
    }
    await saveDesktopNotePatches([{ noteId: note.id, updates: note }])
    this.noteEditRevisions.set(note.id, ++this.editRevision)
    this.notes = [note, ...this.notes.filter(current => current.id !== note.id)]
    return note
  }

  /** 快速记的原稿由编辑器持有，不能用监听器刚读回的新版本替代。 */
  async saveQuickNote(previous: DesktopNote | undefined, title: string, content: string, ownerId?: string): Promise<DesktopNote> {
    if (!previous)
      return this.createNote('markdown', { title, content, visible: false, ownerId })
    if (previous.kind === 'todo' || (previous.sync.ownerId && previous.sync.ownerId !== ownerId))
      throw new Error('Quick note identity changed')
    return this.saveDocument(previous, title, content, ownerId)
  }

  /** 文档和待办都用打开时的快照做并发校验，钉选只改变展示状态。 */
  async saveDocument(previous: DesktopNote, title: string, content: string, ownerId?: string): Promise<DesktopNote> {
    if (previous.sync.ownerId && previous.sync.ownerId !== ownerId)
      throw new Error('Document owner changed')
    const edit = documentEdit(previous, title, ownerId)
    const updatedAt = Math.max(Date.now(), previous.updatedAt + 1)
    const conflicts = await saveDesktopNotePatches([{
      noteId: previous.id,
      edit,
      updates: { title, content, updatedAt, sync: { dirty: true, ownerId, base: noteToRow(previous, '') } },
    }])
    const saved = conflicts.includes(previous.id)
      ? { ...edit.copy, content }
      : { ...previous, title, content, updatedAt, sync: { ...previous.sync, ownerId, dirty: true } }
    // 写入成功后，只更新本窗口仍以原稿为基准的记录。监听器统一读回原生版本，
    // 保留并发改名、窗口位置和同步回执，切换文档不再等待第二次整库读取。
    const current = this.getNoteById(previous.id)
    if (saved.id !== previous.id || !this.unsubscribeLocal) {
      await this.init(true)
    }
    else if (current && current.deletedAt === null && current.content === previous.content
      && current.updatedAt <= updatedAt && current.sync.ownerId === previous.sync.ownerId) {
      const confirmed = {
        ...current,
        title: current.title === previous.title ? title : current.title,
        content,
        updatedAt,
        sync: { ...current.sync, dirty: true, ownerId },
      }
      this.noteEditRevisions.set(current.id, ++this.editRevision)
      this.notes = this.notes.map(n => n.id === current.id ? confirmed : n)
    }
    // 下一笔仍以本次写入的正文为基准，不承认尚未展示的外部编辑。
    return saved
  }

  async updateNote(noteId: string, updates: Partial<DesktopNote>, markDirty = true) {
    const note = this.getNoteById(noteId)
    if (!note || note.deletedAt !== null) {
      return
    }
    const updatedAt = updates.updatedAt ?? Math.max(Date.now(), note.updatedAt + 1)
    const sync = {
      ...(markDirty && !note.sync.dirty ? { base: noteToRow(note, this.session.userId ?? '') } : {}),
      ...updates.sync,
      ...(!note.sync.ownerId && this.session.authenticated ? { ownerId: this.getSyncOwnerId() } : {}),
      dirty: markDirty ? true : (updates.sync?.dirty ?? note.sync.dirty),
    }
    this.notes = this.notes.map(n => n.id === noteId
      ? { ...n, ...updates, updatedAt, sync: { ...n.sync, ...sync } }
      : n,
    )
    // 在本次编辑落盘前，主窗口可能已经确认了上一版。交给原生层决定是否采用编辑前的快照。
    const base = markDirty ? this.pendingUpdates.get(noteId)?.updates.sync?.base ?? sync.base ?? noteToRow(note, this.session.userId ?? '') : undefined
    this.queuePersist(note, { ...updates, updatedAt, sync: base ? { ...sync, base } : sync })
  }

  async updateNoteContent(noteId: string, content: string) {
    await this.updateNote(noteId, { content })
  }

  // 颜色更新：不触发 Rust 窗口命令，但标记 dirty 以同步到 Hai Framework
  async updateNoteColor(noteId: string, color: DesktopNote['color']) {
    await this.updateNote(noteId, { color })
  }

  async updateNoteBounds(noteId: string, bounds: DesktopNoteBounds) {
    const note = this.getNoteById(noteId)
    if (!note) {
      return
    }
    const fallbackBounds = isDesktopNoteBoundsUsable(note.bounds) ? note.bounds : createDefaultDesktopNoteBounds()
    if (!isDesktopNotePositionSane(bounds.x, bounds.y, bounds.monitor)) {
      logger.warn('Rejecting sticky note bounds update with absurd coordinates', { noteId, attemptedBounds: bounds, fallbackBounds })
      return
    }
    const normalizedBounds = normalizeDesktopNoteBounds(bounds, fallbackBounds)
    if (desktopNoteBoundsEqual(normalizedBounds, note.bounds)) {
      return
    }
    // 先落盘再更新内存，确保退出取消后仍能用相同位置重试失败的保存。
    await saveNoteBounds(noteId, normalizedBounds)
    this.notes = this.notes.map(current => current.id === noteId ? { ...current, bounds: normalizedBounds } : current)
  }

  // ==================== 窗口管理 ====================

  async openNoteWindow(noteId: string, activate = false) {
    if (this.cloudSuspended)
      return
    const note = this.getNoteById(noteId)
    if (!note || note.deletedAt !== null) {
      logger.warn('Cannot open note window: note not found', { noteId })
      return
    }
    const effectiveBounds = await resolveOpenBounds(noteId, note.bounds)
    const current = this.getNoteById(noteId)
    if (this.cloudSuspended || !current || current.deletedAt !== null || (note.visible && !current.visible))
      return
    const wasHidden = !current.visible
    if (wasHidden) {
      await this.updateNote(noteId, { visible: true })
      await this.flushPersist()
    }
    const latest = this.getNoteById(noteId)
    if (this.cloudSuspended || !latest?.visible || latest.deletedAt !== null)
      return
    logger.debug('Opening note window', { noteId, bounds: effectiveBounds })
    try {
      await invoke('ensure_desktop_note_window', {
        payload: {
          noteId,
          bounds: effectiveBounds,
          ...(activate ? { activate } : {}),
        },
      })
    }
    catch (error) {
      if (wasHidden) {
        await this.updateNote(noteId, { visible: false })
        await this.flushPersist()
      }
      throw error
    }
    this.notes = this.notes.map(n => (n.id === noteId ? { ...n, bounds: effectiveBounds } : n))
    if (wasHidden)
      this.queueAutoSync()
  }

  /**
   * 关闭指定便签窗口。
   *
   * Rust 端执行 window.close() 会触发目标便签窗口的 onCloseRequested 流程，
   * 由便签窗口自身负责持久化 visible=false（经 `markNoteHiddenLocally`），
   * 因此这里无需再重复标记。
   *
   * 若目标窗口已不存在（例如用户已手动关闭），为保证本地视图一致性，
   * 我们仍对本 store 做一次 visible=false 标记。
   */
  async closeNoteWindow(noteId: string) {
    try {
      await invoke('close_desktop_note_window', {
        payload: { noteId },
      })
    }
    catch (error) {
      logger.warn('Failed to close desktop note window', { noteId, error })
      throw error
    }

    // 便签窗口独立 webview，其 onCloseRequested 会自行更新 visible=false。
    // 但当前 store（主窗口/设置页）的内存副本需要同步更新，否则 UI 列表仍然显示“打开”。
    await this.markNoteHiddenLocally(noteId)
  }

  /**
   * 将便签本地状态标记为不可见并触发云同步。
   *
   * 仅写入本地 store + 持久化 + 云同步 dirty，不调用 Rust 侧窗口命令。
   * 供便签窗口 onCloseRequested 以及主窗口 closeNoteWindow 共用。
   */
  async markNoteHiddenLocally(noteId: string) {
    const note = this.getNoteById(noteId)
    if (!note || !note.visible) {
      return
    }

    await this.updateNote(noteId, { visible: false }, true)

    if (configStore.config.desktopNotesSyncEnabled && this.session.authenticated) {
      this.queueAutoSync()
    }
  }

  /**
   * 恢复所有可见便签窗口 —— 逐个创建，单个失败不阻塞其余
   */
  async restoreVisibleWindows(options?: { recoverHidden?: boolean }) {
    const recoverHidden = options?.recoverHidden ?? false
    const toRestore = recoverHidden ? this.activeNotes : this.visibleNotes
    logger.info('Restoring desktop note windows', {
      recoverHidden,
      total: this.notes.length,
      active: this.activeNotes.length,
      toRestore: toRestore.length,
      noteIds: toRestore.map(n => n.id),
    })
    for (const note of toRestore) {
      if (configStore.config.desktopNotesEnabled === false) {
        return
      }
      try {
        await this.openNoteWindow(note.id)
      }
      catch (error) {
        logger.error('Failed to restore desktop note window', { noteId: note.id, error })
      }
    }
  }

  async hideAllWindows() {
    await invoke('suspend_desktop_note_windows')
  }

  // ==================== 删除 ====================

  async deleteNote(noteId: string) {
    const note = this.getNoteById(noteId)
    if (!note) {
      return
    }

    await this.closeNoteWindow(noteId)

    await this.updateNote(noteId, { visible: false, deletedAt: Date.now() })
    await this.flushPersist()

    // 清理 per-note bounds key（避免孤立 key 占用存储）
    void deleteNoteBounds(noteId)
    if (note.kind === 'todo') {
      void deleteNoteTodoPreferences(noteId).catch(error => logger.warn('Failed to delete note task preferences', { noteId, error }))
    }

    // 如果同步启用且已认证，触发自动同步以推送删除
    if (configStore.config.desktopNotesSyncEnabled && this.session.authenticated) {
      this.queueAutoSync()
    }
  }

  // ==================== 认证 ====================

  /**
   * 邮箱注册
   *
   * 同步由 startAuthListener 回调统一触发，无需在此重复调用
   */
  async signUp(email: string, password: string): Promise<CloudSessionInfo> {
    return this.authenticate(() => signUpWithEmail(email, password))
  }

  async signIn(email: string, password: string): Promise<CloudSessionInfo> {
    return this.authenticate(() => signInWithEmail(email, password))
  }

  private async authenticate(action: () => Promise<CloudSessionInfo>): Promise<CloudSessionInfo> {
    this.authPending = true
    this.authError = null
    // 认证与同步共用队列，避免旧请求读写便签期间凭据被替换。
    const authentication = this.syncQueue.then(async () => {
      await this.flushKnowledge?.()
      if (this.session.authenticated) {
        await this.claimUnownedNotes(this.getSyncOwnerId())
      }
      const result = await action()
      this.session = result
      this.sessionResolved = true
      if (result.authenticated) {
        this.credentialsMissing = false
        await this.claimUnownedNotes(this.getSyncOwnerId())
        await this.platformStore?.releaseSyncProfile(this.getSyncOwnerId())
      }
      return result
    })
    this.syncQueue = authentication.then(() => {}, () => {})
    try {
      return await authentication
    }
    catch (error) {
      this.authError = error instanceof Error ? error.message : String(error)
      throw error
    }
    finally {
      this.authPending = false
    }
  }

  /**
   * 退出登录
   */
  async signOut() {
    this.signingOut = true
    this.clearAutoSyncTimer()
    const signingOut = this.syncQueue.then(async () => {
      await this.flushKnowledge?.()
      // 本地归属保存失败时保留当前账号，允许用户重试。
      if (this.session.authenticated) {
        await this.claimUnownedNotes(this.getSyncOwnerId())
      }
      try {
        await cloudSignOut()
        this.credentialsMissing = true
        this.session = { authenticated: false, email: null, userId: null }
        this.stopChanges()
        await configStore.setDesktopNotesLastSyncedAt(null)
      }
      finally {
        if (!this.session.authenticated) {
          this.platformSyncFailed = false
          await this.platformStore?.releaseSyncProfile()
        }
      }
    })
    this.syncQueue = signingOut.then(() => {}, () => {})
    try {
      await signingOut
    }
    finally {
      this.signingOut = false
    }
  }

  // ==================== 同步 ====================

  /** 目录归属和云会话必须按同一顺序切换，排队期间账号变化则取消本次操作。 */
  withOwner<T>(owner: string | null, action: () => Promise<T>) {
    const job = this.syncQueue.then(async () => {
      if (this.quickNotesOwner !== owner)
        throw new Error('Account changed')
      return action()
    })
    this.syncQueue = job.then(() => {}, () => {})
    return job
  }

  async setKnowledgeSync(enabled: boolean) {
    const owner = this.quickNotesOwner
    if (owner === undefined)
      throw new Error('Account unavailable')
    await this.withOwner(owner, async () => configStore.update({ knowledgeSyncEnabled: enabled }))
    if (enabled && this.canSync())
      this.queueAutoSync()
  }

  async setSyncEnabled(enabled: boolean) {
    await configStore.setDesktopNotesSyncEnabled(enabled)
    if (enabled) {
      if (!this.session.authenticated)
        await this.refreshSession()
      if (this.canSync()) {
        this.startChanges()
        this.queueAutoSync()
      }
    }
    else {
      this.clearAutoSyncTimer()
      this.autoSyncRequested = false
      this.stopChanges()
      await this.syncQueue
      this.platformSyncFailed = false
    }
  }

  /**
   * 执行完整同步（push + pull + merge）
   *
   * 同步流程：
   * 1. 刷新待持久化队列→从存储重读最新数据（避免内存快照过期）
   * 2. 拉取并合并云端数据，再推送当前账号的本地修改
   * 3. 更新本地存储并记录同步时间戳
   * 4. 启动云端变更订阅（如果尚未启动）
   *
   */
  async syncWithCloud(): Promise<DesktopNotesSyncResult> {
    if (this.signingOut || this.cloudSuspended) {
      throw new Error('Cloud session is signing out')
    }
    if (!configStore.config.desktopNotesSyncEnabled)
      throw new Error('Cloud synchronization is disabled')
    this.queuedSyncs++
    this.syncing = true
    const sync = this.syncQueue.then(() => this.performSync())
    this.syncQueue = sync.then(() => {}, () => {})
    try {
      return await sync
    }
    finally {
      this.queuedSyncs--
      this.syncing = this.queuedSyncs > 0
    }
  }

  private async performSync(): Promise<DesktopNotesSyncResult> {
    this.syncError = null

    try {
      if (this.cloudSuspended || this.signingOut) {
        throw new Error('Cloud synchronization is suspended')
      }
      if (!configStore.config.desktopNotesSyncEnabled)
        throw new Error('Cloud synchronization is disabled')
      const ownerId = this.getSyncOwnerId()
      this.startChanges()
      // 联网前持久化便签归属，确保同步失败或退出后也不会把 A 的便签发送给 B。
      await this.claimUnownedNotes(ownerId)
      const includeMarkdown = configStore.config.knowledgeSyncEnabled !== false
      const snapshot = (await getDesktopNotes()).filter(note => note.sync.ownerId === ownerId && (includeMarkdown || note.kind === 'todo'))

      logger.info('Sync starting', {
        localCount: snapshot.length,
        lastSyncedAt: configStore.config.desktopNotesLastSyncedAt,
      })

      const { notes, result } = await performFullSync(
        snapshot,
        this.session.userId!,
        includeMarkdown,
      )

      if (this.getSyncOwnerId() !== ownerId) {
        throw new Error('Cloud session changed during synchronization')
      }
      await this.applySyncedNotes(snapshot, notes.map(note => note.sync.ownerId === ownerId
        ? note
        : { ...note, sync: { ...note.sync, ownerId } }))

      if (this.platformStore && this.canSync() && this.getSyncOwnerId() === ownerId) {
        try {
          await this.platformStore.syncWithCloud(ownerId, this.session.userId!)
          this.platformSyncFailed = false
        }
        catch (error) {
          this.platformSyncFailed = true
          logger.warn('Failed to synchronize platform configuration', { errorName: error instanceof Error ? error.name : 'UnknownError' })
        }
      }

      logger.info('Sync completed', {
        mergedCount: notes.length,
        pushed: result.pushed,
        pulled: result.pulled,
      })

      // 更新最后同步时间
      await configStore.setDesktopNotesLastSyncedAt(result.syncedAt)

      // 启动云端变更订阅（如果尚未启动）
      this.startChanges()

      return result
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.syncError = message
      throw error
    }
  }

  /**
   * 合并短时间内的保存，连续输入也不会一直推迟已落盘的上传。
   */
  queueAutoSync() {
    if (!this.canSync() || this.autoSyncTimer || navigator.onLine === false)
      return
    this.autoSyncTimer = setTimeout(() => {
      this.autoSyncTimer = null
      if (this.canSync())
        void this.performAutoSync()
    }, DESKTOP_NOTES.SYNC_DEBOUNCE_MS)
  }

  private performAutoSync(): Promise<void> {
    if (!this.canSync() || navigator.onLine === false)
      return Promise.resolve()
    this.clearAutoSyncTimer()
    this.autoSyncRequested = true
    if (this.autoSyncActive)
      return this.autoSyncActive
    const active = (async () => {
      while (this.autoSyncRequested && this.canSync() && navigator.onLine) {
        this.autoSyncRequested = false
        try {
          await this.syncWithCloud()
        }
        catch (error) {
          logger.warn('Auto-sync failed', error)
        }
      }
    })()
    this.autoSyncActive = active
    void active.finally(() => {
      if (this.autoSyncActive === active)
        this.autoSyncActive = null
    })
    return active
  }

  // ==================== 云端变更 ====================

  suspendCloudActivity() {
    this.cloudSuspended = true
    this.autoSyncRequested = false
    this.stopChanges()
    this.clearAutoSyncTimer()
  }

  resumeCloudActivity() {
    this.cloudSuspended = false
    if (configStore.config.desktopNotesSyncEnabled && this.session.authenticated) {
      this.startChanges()
      this.queueAutoSync()
    }
  }

  private startChanges(retrySession = false) {
    const canRetrySession = retrySession && configStore.config.desktopNotesSyncEnabled
      && !this.cloudSuspended && !this.signingOut && isCloudSyncAvailable()
    const owner = this.session.authenticated ? this.getSyncOwnerId() : undefined
    if ((this.unsubscribeChanges && this.changesOwner === owner) || (!this.canSync() && !canRetrySession)) {
      return
    }
    this.stopChanges()
    this.changesOwner = owner
    this.unsubscribeChanges = subscribeToChanges((changed) => {
      if (changed && this.cloudChangeActive && this.canSync()) {
        void this.performAutoSync()
        return
      }
      void this.observeCloudChange()
    }, this.session.userId ?? undefined)
  }

  private observeCloudChange(): Promise<void> {
    if (this.cloudChangeActive)
      return this.cloudChangeActive
    const observing = (async () => {
      if (!configStore.config.desktopNotesSyncEnabled || this.cloudSuspended || this.signingOut)
        return
      if (!this.session.authenticated)
        await this.refreshSession()
      if (this.canSync())
        await this.performAutoSync()
    })().catch(error => logger.warn('Failed to refresh cloud changes', error))
    this.cloudChangeActive = observing
    void observing.finally(() => {
      if (this.cloudChangeActive === observing)
        this.cloudChangeActive = null
    })
    return observing
  }

  private stopChanges() {
    this.unsubscribeChanges?.()
    this.unsubscribeChanges = null
    this.changesOwner = undefined
  }

  private async applySyncedNotes(snapshot: DesktopNote[], merged: DesktopNote[]) {
    // 先落盘网络请求期间的新编辑，再应用条件补丁，避免旧响应仍匹配旧磁盘版本。
    await this.flushPersist()
    const previous = new Map(snapshot.map(note => [note.id, note]))
    const changed = merged.filter(note => note !== previous.get(note.id))
    if (!changed.length)
      return
    // 不提交远端删除标记，直到编辑窗口保存了仍在输入框里的待办草稿。
    for (const note of changed) {
      const before = previous.get(note.id)
      if (before?.visible && before.deletedAt === null && (!note.visible || note.deletedAt !== null)) {
        await invoke('close_desktop_note_window', { payload: { noteId: note.id, waitForClose: true } })
      }
    }
    const latest = new Map((await getDesktopNotes()).map(note => [note.id, note]))
    const patches: DesktopNotePatch[] = []
    for (const note of changed) {
      const before = previous.get(note.id)
      const current = latest.get(note.id)
      if (before && current?.sync.dirty && current.sync.ownerId === before.sync.ownerId && current.updatedAt !== before.updatedAt) {
        const updates = rebaseDesktopEdit(before, current, note, this.session.userId!)
        patches.push({ noteId: note.id, updates, ifUnchanged: { updatedAt: current.updatedAt } })
        if (updates.sync.dirty)
          this.queueAutoSync()
      }
      else {
        patches.push({ noteId: note.id, updates: note, ifUnchanged: { updatedAt: before?.updatedAt ?? null } })
      }
    }
    if (patches.length) {
      await saveDesktopNotePatches(patches)
    }
    await this.init(true)
    if (this.cloudSuspended) {
      return
    }
    if (configStore.config.desktopNotesEnabled) {
      for (const incoming of changed) {
        const before = previous.get(incoming.id)
        const current = this.getNoteById(incoming.id)
        if (
          incoming.visible && incoming.deletedAt === null
          && current?.visible && current.deletedAt === null
          && current.sync.ownerId === incoming.sync.ownerId
          && (!before || !before.visible)
          && !this.cloudSuspended
        ) {
          await this.openNoteWindow(current.id)
        }
      }
    }
  }
}

export const desktopNotesStore = new DesktopNotesStore()
