import { i18n } from '$lib/i18n'
import { KNOWLEDGE } from '$lib/utils/constants'
import { invoke } from '@tauri-apps/api/core'
import { desktopNotesStore as notes } from './desktop-notes.svelte'

interface Report {
  root: string
  files: Record<string, string>
  changed: boolean
  blocked: boolean
  missing: string[]
  conflicts: string[]
  skipped: number
}

class Knowledge {
  report = $state.raw<Report>()
  private requests = $state(0)
  readonly busy = $derived(this.requests > 0)
  error = $state(false)
  conflict = $state('')
  question = $state('')
  openId = $state('')
  exiting = $state(false)
  flushEditor?: () => Promise<void>
  private pending?: ReturnType<typeof setTimeout>
  private account?: string | null
  private generation = 0
  private tail = Promise.resolve(false)

  // 身份未核验时不扫描。每轮只取索引和状态，正文变更仍通过原便签监听器刷新。
  ownerChanged(owner: string | null | undefined) {
    clearTimeout(this.pending)
    this.generation++
    this.account = owner
    this.report = undefined
    this.error = false
    this.conflict = ''
    this.question = ''
    if (owner !== undefined)
      void this.refresh(true)
  }

  schedule() {
    if (!this.report?.root || this.exiting)
      return
    clearTimeout(this.pending)
    this.pending = setTimeout(() => this.refresh(), KNOWLEDGE.FILE_DELAY_MS)
  }

  refresh(force = false, root?: string, restore?: string): Promise<boolean> {
    const owner = this.account
    if (owner === undefined || this.exiting)
      return Promise.resolve(false)
    // 串行保留每次请求的参数与回执。切换账号后，即使切回同一账号，旧请求也不能重放。
    const generation = this.generation
    clearTimeout(this.pending)
    this.requests++
    this.tail = this.tail.then(() => this.scan(owner, generation, force, root, restore))
    return this.tail
  }

  private async scan(owner: string | null, generation: number, force: boolean, root?: string, restore?: string) {
    try {
      if (generation !== this.generation || this.exiting)
        return false
      const report = await notes.withOwner(owner, async () => {
        await notes.flushPersistPublic()
        if (generation !== this.generation || this.exiting)
          return
        return invoke<Report>('knowledge_sync', { owner, root, force, restore, conflictLabel: i18n.t('knowledge.copy') })
      })
      if (!report || generation !== this.generation)
        return false
      if (report.conflicts.length)
        this.conflict = report.conflicts[0]
      this.report = report
      this.error = false
      if (report.changed)
        await notes.init(true)
      return !report.blocked
    }
    catch {
      if (generation === this.generation)
        this.error = true
      return false
    }
    finally {
      this.requests--
    }
  }
}

export const knowledge = new Knowledge()
