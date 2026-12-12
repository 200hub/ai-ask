import { apiClient } from '@h-ai/api-client'
import { SupabaseSync } from 'ai-ask-shared/supabase-sync'
import { expect, it, vi } from 'vitest'
import { CloudService } from '../src/lib/cloud'
import { saveLocalNote } from '../src/lib/library'

it('requests a recovery email from the selected Supabase project without signing into the device', async () => {
  const requests: Request[] = []
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init))
    return Promise.resolve(Response.json({}))
  })
  try {
    const cloud = new CloudService()
    await cloud.resetPassword({ provider: 'supabase', server: 'https://sync.example.test', publicKey: 'sb_publishable_fixture' }, 'member@example.test')
    expect(requests).toHaveLength(1)
    expect(new URL(requests[0].url).pathname).toBe('/auth/v1/recover')
    expect(requests[0].method).toBe('POST')
    expect(await requests[0].json()).toMatchObject({ email: 'member@example.test' })
    expect(await cloud.hasCredentials()).toBe(false)
  }
  finally { vi.unstubAllGlobals() }
})

it('reads all notes and platforms when PostgREST caps pages below the requested size', async () => {
  const note = saveLocalNote({ kind: 'todo', color: 'mint', title: '', content: '- [ ] 任务' }, 'owner')
  const ids = ['a', 'b', 'c']
  const notes = ids.map(id => ({ ...note, id }))
  const platforms = ids.map(id => ({ id, user_id: 'owner', updated_at: 1, settings: null }))
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const table = url.pathname.endsWith('/desktop_notes') ? notes : platforms
    const after = url.searchParams.get('id')?.slice(3) ?? ''
    const rows = table.filter(row => row.id > after)
    const page = rows.slice(0, 2)
    return Response.json(page, { headers: { 'content-range': `0-${page.length - 1}/${rows.length}` } })
  })
  try {
    const sync = new SupabaseSync('https://sync.example.test', 'sb_publishable_fixture', apiClient.tokenStorage.memory()).forUser('owner')
    const noteResult = await sync.notes.list({})
    expect(noteResult.success && noteResult.data.map(row => row.id)).toEqual(ids)
    const platformResult = await sync.platforms.reconcile({ changes: [] })
    expect(platformResult.success && platformResult.data.map(row => row.id)).toEqual(ids)
  }
  finally { vi.unstubAllGlobals() }
})
