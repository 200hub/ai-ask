import { apiClient } from '@h-ai/api-client'
import { SupabaseSync } from 'ai-ask-shared/supabase-sync'
import { expect, it, vi } from 'vitest'
import { saveLocalNote } from '../src/lib/library'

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
    const platformResult = await sync.platforms.sync({ changes: [] })
    expect(platformResult.success && platformResult.data.map(row => row.id)).toEqual(ids)
  }
  finally { vi.unstubAllGlobals() }
})
