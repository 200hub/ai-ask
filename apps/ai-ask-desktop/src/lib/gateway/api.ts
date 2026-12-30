import type { Model } from './engine'
import type { Message } from './turn'
import { configStore } from '$lib/stores/config.svelte'
import { Channel, invoke } from '@tauri-apps/api/core'
import { chat, failureCode, resetClient } from './engine'

type Job = { kind: 'request', id: string, model: Model, messages: Message[] } | { kind: 'cancel', id: string }
export interface Endpoint { port: number, key: string }

export class LocalApi {
  private requests = new Map<string, AbortController>()
  private channel?: Channel<Job>
  private starting?: Promise<Endpoint>

  async enable(port: number) {
    if (!configStore.config.gatewayEnabled)
      throw new Error('cancelled')
    if (this.channel || this.starting)
      throw new Error('busy')
    const events = new Channel<Job>()
    events.onmessage = (job) => {
      if (events !== this.channel || !configStore.config.gatewayEnabled)
        return
      if (job.kind === 'cancel')
        this.requests.get(job.id)?.abort()
      else
        void this.handle(job)
    }
    this.channel = events
    try {
      this.starting = invoke<Endpoint>('gateway_start', { port, events })
      const endpoint = await this.starting
      if (events !== this.channel)
        throw new Error('cancelled')
      return endpoint
    }
    catch (error) {
      this.channel = undefined
      throw error
    }
    finally {
      this.starting = undefined
    }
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
    // 设置页可在端口绑定期间关掉整个功能，不能让 stop 先于 start 到达原生层。
    if (this.starting)
      await this.starting.catch(() => {})
    await invoke('gateway_stop')
  }
}
