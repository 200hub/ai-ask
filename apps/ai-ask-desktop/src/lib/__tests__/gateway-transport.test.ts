import { compileFunction } from 'node:vm'
import { invoke } from '@tauri-apps/api/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelPage } from '../gateway/transport'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('../utils/childWebview', () => ({ ChildWebviewProxy: class {} }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  document.body.replaceChildren()
})

describe('injected WebView bridge', () => {
  it('waits for a document only when the first script did not execute', async () => {
    const page = new ModelPage('deepseek', null)
    vi.mocked(invoke).mockRejectedValueOnce('WEBVIEW_READY_TIMEOUT').mockResolvedValueOnce({ sent: true })
    await expect(page.call({ action: 'start', prompt: 'hi', resume: false })).resolves.toEqual({ sent: true })
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('does not resubmit when the website may already have handled the click', async () => {
    const page = new ModelPage('deepseek', null)
    vi.mocked(invoke).mockRejectedValueOnce('EXTRACT_TIMEOUT')
    await expect(page.call({ action: 'start', prompt: 'hi', resume: false })).rejects.toThrow('timeout')
    expect(invoke).toHaveBeenCalledOnce()
  })
  it.each([
    ['/sign_in', true, 'login'],
    ['/sign_in', false, 'login'],
    ['/chat/s/other', true, 'session'],
  ] as const)('reports %s with page hook %s using the compiled script', async (pathname, hook, expected) => {
    const location = { origin: 'https://chat.deepseek.com', pathname, href: '' }
    const page = new ModelPage('deepseek', null)
    const web = hook ? { __aiAskWebModel: { receive: null } } : {}
    vi.mocked(invoke).mockImplementation(async (_, args) => {
      // 运行传给 Tauri 的最终脚本，覆盖原始文本模块拼接、页面跳转和桥接回包。
      const { payload } = args as { payload: { script: string } }
      const run = compileFunction(`return ${payload.script}`, ['window', 'document', 'location'])
      await run(web, document, location)
      const url = new URL(location.href)
      expect(url.origin).toBe('https://injection.localhost')
      return JSON.parse(atob(url.searchParams.get('d')!.replaceAll('-', '+').replaceAll('_', '/')))
    })
    await expect(page.call({ action: 'start', prompt: 'hi', resume: false })).rejects.toThrow(expected)
    expect(invoke).toHaveBeenCalledOnce()
  })
})
