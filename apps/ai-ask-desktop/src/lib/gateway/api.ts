import type { Model } from './engine'
import type { Message } from './turn'
import { Channel, invoke } from '@tauri-apps/api/core'
import { chat, failureCode, resetClient } from './engine'

type Job = { kind: 'request', id: string, model: Model, messages: Message[] } | { kind: 'cancel', id: string }
export interface Endpoint { port: number, key: string }

export class LocalApi {
  private requests = new Map<string, AbortController>()
  private channel?: Channel<Job>

  async enable(port: number) {
    const events = new Channel<Job>()
    events.onmessage = (job) => {
      if (events !== this.channel)
        return
      if (job.kind === 'cancel')
        this.requests.get(job.id)?.abort()
      else
        void this.handle(job)
    }
    this.channel = events
    return invoke<Endpoint>('gateway_start', { port, events })
  }

  private async handle({ id, model, messages }: Extract<Job, { kind: 'request' }>) {
    const controller = new AbortController()
    this.requests.set(id, controller)
    const reply = (data: { kind: string, text?: string, code?: string }) =>
      invoke<void>('gateway_reply', { id, reply: data })
    try {
      await chat('api', model, messages, controller.signal, text => reply({ kind: 'delta', text }))
      await reply({ kind: 'done' })
    }
    catch (error) {
      if (!controller.signal.aborted)
        await reply({ kind: 'error', code: failureCode(error) }).catch(() => {})
    }
    finally {
      this.requests.delete(id)
    }
  }

  async disable() {
    this.channel = undefined
    for (const job of this.requests.values())
      job.abort()
    resetClient('api')
    await invoke('gateway_stop')
  }
}
