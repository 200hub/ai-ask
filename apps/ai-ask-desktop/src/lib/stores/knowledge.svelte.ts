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
  busy = $state(false)
  error = $state(false)
  conflict = $state('')
  question = $state('')
  openId = $state('')
  exiting = $state(false)
  flushEditor?: () => Promise<void>
  private pending?: ReturnType<typeof setTimeout>
  private account?: string | null
  private again = false

  // 身份未核验时不扫描。每轮只取索引和状态，正文变更仍通过原便签监听器刷新。
  ownerChanged(owner: string | null | undefined) {
    clearTimeout(this.pending)
    this.account = owner
    this.report = undefined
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

  async refresh(force = false, root?: string, restore?: string) {
    const owner = this.account
    if (owner === undefined || this.exiting)
      return false
    if (this.busy) {
      this.again = true
      return false
    }
    clearTimeout(this.pending)
    this.busy = true
    try {
      const report = await notes.withOwner(owner, async () => {
        await notes.flushPersistPublic()
        return invoke<Report>('knowledge_sync', { owner, root, force, restore, conflictLabel: i18n.t('knowledge.copy') })
      })
      if (owner !== this.account)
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
      if (owner === this.account)
        this.error = true
      return false
    }
    finally {
      this.busy = false
      if (this.again) {
        this.again = false
        void this.refresh()
      }
    }
  }
}

export const knowledge = new Knowledge()
