import type { HaiResult } from '@h-ai/core'
import type { Browser, BrowserContext, Locator, Page, TestInfo } from '@playwright/test'
import { Buffer } from 'node:buffer'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { apiClient } from '@h-ai/api-client'
import { chromium, expect, test } from '@playwright/test'
import { syncContract } from 'ai-ask-contract'

const executable = process.env.AI_ASK_E2E_EXE
const dataDirectory = process.env.AI_ASK_E2E_DATA
const occupied = 'Control+Alt+Shift+F9'
const replacement = 'Control+Alt+Shift+F10'
const translation = 'Control+Alt+Shift+F11'
const runCommand = promisify(execFile)
const serviceDirectory = fileURLToPath(new URL('../../../packages/ai-ask-serv/', import.meta.url))

const translationPage = `<!doctype html><meta charset="utf-8"><title>Translation fixture</title>
<textarea aria-label="Source text"></textarea>
<div data-language-for-alternatives="zh-CN"></div>
<script>
const output = document.querySelector('div');
document.querySelector('textarea').addEventListener('input', ({ target }) => {
  const text = target.value;
  setTimeout(() => { output.textContent = '译文 ' + text; }, 650);
});
</script>`

const chatPage = `<!doctype html><meta charset="utf-8"><title>AI fixture</title>
<style>#prompt-textarea { white-space: pre-wrap; } #prompt-textarea p { margin: 0; }</style>
<form id="composer">
  <div id="prompt-textarea" class="ProseMirror" contenteditable="true" role="textbox" aria-label="Message" aria-multiline="true"><p><br></p></div>
  <button id="composer-submit-button" data-testid="send-button" type="submit" disabled>Send</button>
</form>
<output id="sent-prompts" hidden>[]</output>
<output id="composed-prompt" hidden></output>
<output id="submit-attempts" hidden>0</output>
<output id="submission-document-state" hidden></output>
<script>
const form = document.querySelector('#composer');
const editor = document.querySelector('#prompt-textarea');
const send = document.querySelector('[data-testid="send-button"]');
const sentPrompts = document.querySelector('#sent-prompts');
const composedPrompt = document.querySelector('#composed-prompt');
const submitAttempts = document.querySelector('#submit-attempts');
const submissionDocumentState = document.querySelector('#submission-document-state');
const submitted = [];
let allowSend = true;
let acceptSubmit = true;
let composerState = '';
window.addEventListener('allow-send', event => {
  allowSend = event.detail;
  send.disabled = !allowSend || !composerState.trim();
});
window.addEventListener('accept-submit', event => { acceptSubmit = event.detail; });
// The model separates paragraphs from rendered block boundaries.
const readComposer = () => editor.innerText.replace(/\\n{2,}/g, '\\n\\n');
editor.addEventListener('input', event => {
  if (!(event instanceof InputEvent) || !event.inputType.startsWith('insert')) return;
  composerState = readComposer();
  composedPrompt.textContent = composerState;
  send.disabled = !allowSend || !composerState.trim();
});
form.addEventListener('submit', event => {
  event.preventDefault();
  submitAttempts.textContent = String(Number(submitAttempts.textContent) + 1);
  if (!acceptSubmit || send.disabled || !composerState.trim() || readComposer() !== composerState) return;
  const text = composerState;
  submissionDocumentState.textContent = document.readyState;
  submitted.push(text);
  sentPrompts.textContent = JSON.stringify(submitted);
  composerState = '';
  editor.innerHTML = '<p><br></p>';
  send.disabled = true;
  const message = document.createElement('article');
  message.innerHTML = '<div data-message-author-role="assistant"><div class="markdown"><p></p></div></div>';
  message.querySelector('p').textContent = '生成中';
  document.body.append(message);
  setTimeout(() => {
    message.querySelector('p').textContent = '解释 ' + text.split('\\n\\n').at(-1);
    const done = document.createElement('button');
    done.dataset.testid = 'good-response-turn-action-button';
    done.textContent = 'Like';
    message.querySelector('[data-message-author-role="assistant"]').append(done);
  }, 500);
});
</script>`

test.skip(process.platform !== 'win32' || !executable || !dataDirectory, 'Requires a Windows test build with isolated app data')

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Could not allocate a debugging port')
  }
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return address.port
}

async function openApp(testInfo: TestInfo) {
  const port = await freePort()
  const endpoint = `http://127.0.0.1:${port}`
  const processOptions = {
    windowsHide: true,
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
  }
  const processHandle = spawn(executable!, [], processOptions)
  const logs: string[] = []
  processHandle.on('exit', (code, signal) => logs.push(`Native process exited: code=${code}, signal=${signal}\n`))
  processHandle.stdout.on('data', chunk => logs.push(String(chunk)))
  processHandle.stderr.on('data', chunk => logs.push(String(chunk)))
  let browser: Browser | undefined
  let closed = false
  async function close() {
    if (closed) {
      return
    }
    closed = true
    if (processHandle.exitCode === null && processHandle.signalCode === null) {
      const exited = once(processHandle, 'exit')
      processHandle.kill()
      await exited
    }
    await browser?.close().catch(() => {})
    await testInfo.attach('native-log', { body: logs.join(''), contentType: 'text/plain' })
  }
  try {
    await expect.poll(async () => {
      if (processHandle.exitCode !== null) {
        throw new Error(`AI Ask exited with ${processHandle.exitCode}\n${logs.join('')}`)
      }
      return (await fetch(`${endpoint}/json/version`).catch(() => null))?.ok ?? false
    }, { timeout: 30_000 }).toBe(true)
    browser = await chromium.connectOverCDP(endpoint)
    const context = browser.contexts()[0]
    const main = await findWindow(context, 'main')
    const identifier = await invoke<string>(main, 'plugin:app|identifier')
    if (!identifier.startsWith('com.200hub.aiask.'))
      throw new Error('Refuse to control an application without an isolated E2E identifier')
    main.on('pageerror', error => logs.push(`WebView: ${error.stack ?? error.message}\n`))
    main.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') {
        logs.push(`WebView: ${message.text()}\n`)
      }
    })
    await main.getByRole('button', { name: '设置', exact: true }).waitFor({ timeout: 12_000 })
    return {
      main,
      context,
      processHandle,
      launchAgain: () => spawn(executable!, [], processOptions),
      close,
    }
  }
  catch (error) {
    await close()
    throw error
  }
}

async function getLabel(page: Page) {
  return page.evaluate(() => (window as unknown as {
    __TAURI_INTERNALS__?: { metadata: { currentWebview: { label: string } } }
  }).__TAURI_INTERNALS__?.metadata.currentWebview.label).catch(() => undefined)
}

function noteIdFromUrl(page: Page) {
  const hash = new URL(page.url()).hash.slice(1)
  return new URL(hash, 'https://app.invalid').searchParams.get('noteId')
}

async function findWindow(context: BrowserContext, label: string) {
  let matched: Page | undefined
  await expect.poll(async () => {
    for (const page of context.pages()) {
      if ((await getLabel(page))?.startsWith(label)) {
        matched = page
        return true
      }
    }
    return false
  }).toBe(true)
  return matched!
}

function invoke<T>(page: Page, command: string, payload: Record<string, unknown> = {}) {
  return page.evaluate(([command, payload]) => (window as unknown as {
    __TAURI_INTERNALS__: { invoke: (command: string, args: Record<string, unknown>) => Promise<T> }
  }).__TAURI_INTERNALS__.invoke(command, payload), [command, payload] as const)
}

async function isVisible(page: Page) {
  return invoke<boolean>(page, 'plugin:window|is_visible', { label: await getLabel(page) })
}

async function screenshot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`)
  await page.screenshot({ path, animations: 'disabled' })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

async function seedConfig(selectionPlatformId = 'chatgpt', selectionToolbarEnabled = true) {
  if (!dataDirectory!.endsWith('windows-profile')) {
    throw new Error('Expected a dedicated windows-profile test data directory')
  }
  await mkdir(dataDirectory!, { recursive: true })
  const config = {
    app_config: {
      locale: 'zh-CN',
      theme: 'light',
      firstRun: false,
      preloadDefaultPlatforms: false,
      selectionToolbarEnabled,
      selectionToolbarUseFloatingWindow: true,
      selectionToolbarDefaultPlatformId: selectionPlatformId,
      desktopNotesEnabled: false,
      globalHotkey: occupied,
      translationHotkey: translation,
      quickNotesHotkey: 'Control+Alt+Shift+F7',
      selectionToolbarHotkey: 'Control+Alt+Shift+F8',
    },
  }
  await writeFile(resolve(dataDirectory!, 'config.json'), JSON.stringify(config))
}

async function seedExitNotes() {
  await seedConfig()
  const path = resolve(dataDirectory!, 'config.json')
  const config = JSON.parse(await readFile(path, 'utf8'))
  config.app_config.desktopNotesEnabled = true
  config.desktop_notes = [
    { id: 'exit-markdown', content: '# 退出保存测试', visible: true },
    { id: 'exit-todo', content: '- [ ] 退出前任务', visible: true, kind: 'todo' },
    { id: 'exit-hidden', content: '保持关闭的便签', visible: false },
  ].map(note => ({
    ...note,
    title: '',
    color: 'sunny',
    bounds: { x: 120, y: 120, width: 320, height: 280 },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deletedAt: null,
    sync: { dirty: true, lastSyncedAt: null },
  }))
  await writeFile(path, JSON.stringify(config))
}

async function requestGracefulExit(app: Awaited<ReturnType<typeof openApp>>) {
  // Native exit intentionally disconnects CDP, so observe the owned process as the result.
  await invoke(app.main, 'request_app_exit').catch((error: Error) => {
    if (!/closed|disconnected|destroyed|connection/i.test(error.message))
      throw error
  })
  await expect.poll(() => app.processHandle.exitCode, { timeout: 15_000 }).toBe(0)
}

function checked<T>(result: HaiResult<T>): T {
  if (!result.success)
    throw new Error(result.error.message)
  return result.data
}

async function openSyncServer(testInfo: TestInfo) {
  // 与 Playwright 启动的 Vite 内置同步地址一致。
  const port = 31422
  const address = `http://127.0.0.1:${port}`
  const directory = testInfo.outputPath('hai-serv')
  await mkdir(directory, { recursive: true })
  const child = spawn(process.execPath, [
    resolve(serviceDirectory, 'dist/index.js'),
  ], {
    windowsHide: true,
    cwd: serviceDirectory,
    env: {
      ...process.env,
      HAI_CORE_ENV: 'test',
      HAI_CORE_LOGGING_LEVEL: 'warn',
      HAI_DB_TYPE: 'sqlite',
      HAI_DB_DATABASE: resolve(directory, 'test.sqlite'),
      HAI_SERV_SERVER_HOST: '127.0.0.1',
      HAI_SERV_SERVER_PORT: String(port),
      HAI_SERV_CORS_ORIGIN: 'http://localhost:1420,http://127.0.0.1:1420',
      HAI_SERV_CORS_NATIVEORIGINS: 'tauri://localhost,http://tauri.localhost,https://tauri.localhost',
    },
  })
  let logs = ''
  child.stdout.on('data', (chunk) => {
    logs += String(chunk)
  })
  child.stderr.on('data', (chunk) => {
    logs += String(chunk)
  })
  async function close() {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    await testInfo.attach('hai-serv-log', { body: logs, contentType: 'text/plain' })
  }
  try {
    await expect.poll(async () => {
      if (child.exitCode !== null)
        throw new Error(`Sync service exited: ${logs}`)
      return (await fetch(`${address}/health`).catch(() => null))?.ok ?? false
    }, { timeout: 30_000 }).toBe(true)
    return { url: `${address}/api/v1`, close }
  }
  catch (error) {
    await close()
    throw error
  }
}

async function openSettings(page: Page) {
  const settings = page.getByRole('button', { name: '设置', exact: true })
  const navigation = page.getByRole('navigation', { name: '设置' })
  await expect.poll(async () => {
    if (!await navigation.isVisible()) {
      await settings.dispatchEvent('click')
    }
    return navigation.isVisible()
  }).toBe(true)
}

async function addTodo(page: Page, text: string) {
  const editor = page.locator('.todo-editor')
  await expect(editor).toBeVisible()
  if (await editor.getAttribute('data-editing') === 'false') {
    await editor.dispatchEvent('dblclick')
  }
  const input = page.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' })
  await input.fill(text)
  await input.press('Enter')
}

interface NativeWindowState {
  hwnd: number
  visible: boolean
  iconic: boolean
  cloakFlags: number
  centerHitsWindow: boolean
  topmost: boolean
  rect: NativeRect
}

interface NativeRect {
  left: number
  top: number
  right: number
  bottom: number
}

interface NativePoint {
  x: number
  y: number
}

interface NativeDrag {
  from: NativePoint
  to: NativePoint
}

interface DesktopState {
  foregroundHwnd: number
  foregroundClassName: string
  note: NativeWindowState
  main: NativeWindowState
}

async function openDesktopProbe(pid: number) {
  const probe = spawn('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fileURLToPath(new URL('./show-desktop.ps1', import.meta.url)),
    '-ProcessId',
    String(pid),
    '-Interactive',
  ], { windowsHide: true })
  const lines = createInterface({ input: probe.stdout })[Symbol.asyncIterator]()
  const exited = once(probe, 'exit')
  let stderr = ''
  probe.stderr.on('data', (chunk: Buffer) => {
    stderr += String(chunk)
  })
  probe.stdin.on('error', () => {})
  async function nextLine() {
    const line = await lines.next()
    if (line.done) {
      throw new Error(`Desktop probe exited. ${stderr}`)
    }
    return JSON.parse(line.value)
  }
  async function close() {
    if (probe.exitCode === null && probe.signalCode === null) {
      probe.stdin.end('{"action":"Exit"}\n')
      await exited
    }
  }
  try {
    expect(await nextLine()).toEqual({ ready: true })
    return {
      async inspect(action = 'Inspect', screenshotPath?: string, drag?: NativeDrag): Promise<DesktopState> {
        probe.stdin.write(`${JSON.stringify({ action, screenshotPath, settleMs: 180, ...drag })}\n`)
        const state = await nextLine() as DesktopState | { error: string }
        if ('error' in state) {
          throw new Error(state.error)
        }
        return state
      },
      close,
    }
  }
  catch (error) {
    await close()
    throw error
  }
}

async function requireInputDesktop() {
  const { stdout } = await runCommand('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fileURLToPath(new URL('./input-desktop.ps1', import.meta.url)),
    '-Describe',
  ], { windowsHide: true })
  const input = JSON.parse(stdout.trim()) as { available: boolean, reason: string | null }
  test.skip(!input.available, input.reason ?? 'Requires the Windows interactive input desktop')
}

interface ExternalSelectionState {
  hwnd: number
  editHwnd: number
  inputForegroundHwnd: number
  inputForegroundPid: number
  foregroundHwnd: number
  foregroundPid: number
  windowClass: string
  editClass: string
  selectedText: string
}

async function openSelectionFixture(testInfo: TestInfo) {
  const fixture = spawn('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fileURLToPath(new URL('./external-selection.ps1', import.meta.url)),
  ], { windowsHide: true })
  let logs = ''
  fixture.stderr.on('data', (chunk: Buffer) => {
    logs += String(chunk)
  })
  fixture.stdin.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') {
      logs += `${error.message}\n`
    }
  })
  const exited = once(fixture, 'exit')
  const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]()
  async function nextLine() {
    const line = await lines.next()
    if (line.done) {
      throw new Error(`External selection fixture exited. ${logs}`)
    }
    return JSON.parse(line.value)
  }
  async function close() {
    if (fixture.exitCode === null && fixture.signalCode === null) {
      fixture.stdin.end('Exit\n')
      const watchdog = setTimeout(() => fixture.kill(), 2000)
      try {
        await exited
      }
      finally {
        clearTimeout(watchdog)
      }
    }
    await testInfo.attach('external-selection-log', { body: logs, contentType: 'text/plain' })
  }
  try {
    expect(await nextLine()).toEqual({ ready: true })
    return {
      pid: fixture.pid,
      async run(command: 'DragFirst' | 'DragSecond' | 'Hotkey'): Promise<ExternalSelectionState | { inputError: string }> {
        fixture.stdin.write(`${command}\n`)
        const state = await nextLine() as ExternalSelectionState | { inputError: string }
        await testInfo.attach(command, { body: JSON.stringify(state), contentType: 'application/json' })
        if ('inputError' in state) {
          return state
        }
        expect(state.inputForegroundHwnd).toBe(state.hwnd)
        expect(state.inputForegroundPid).toBe(fixture.pid)
        expect(state.editHwnd).not.toBe(state.hwnd)
        expect(state.editClass.toUpperCase()).toBe('EDIT')
        return state
      },
      close,
    }
  }
  catch (error) {
    await close()
    throw error
  }
}

test('native external text selection opens the toolbar and honors ignored apps', async () => {
  await requireInputDesktop()
  const testInfo = test.info()
  await seedConfig()
  const app = await openApp(testInfo)
  let fixture: Awaited<ReturnType<typeof openSelectionFixture>> | undefined
  interface ToolbarState {
    last_text: string | null
    ignored_apps: string[]
  }
  const snapshot = () => invoke<ToolbarState>(app.main, 'get_selection_toolbar_state')
  const first = 'External drag selection'
  const second = 'Ignored external selection'
  async function dragText(command: 'DragFirst' | 'DragSecond', expectedText: string) {
    let selected: ExternalSelectionState | undefined
    // A desktop can coalesce input while the test fixture is being activated. Verify the native selection.
    await expect.poll(async () => {
      const result = await fixture!.run(command)
      if ('inputError' in result) {
        return result.inputError
      }
      selected = result
      return result.selectedText
    }, { timeout: 5000 }).toBe(expectedText)
    return selected!
  }
  async function pressSelectionHotkey(expectedText: string) {
    await expect.poll(async () => {
      const result = await fixture!.run('Hotkey')
      return 'inputError' in result ? result.inputError : result.selectedText
    }, { timeout: 5000 }).toBe(expectedText)
  }
  try {
    await invoke(app.main, 'hide_window')
    await expect.poll(() => isVisible(app.main)).toBe(false)
    fixture = await openSelectionFixture(testInfo)
    expect(fixture.pid).not.toBe(app.processHandle.pid)
    const drag = await dragText('DragFirst', first)
    await expect.poll(snapshot).toMatchObject({ last_text: first })
    const toolbar = await findWindow(app.context, 'selection-toolbar')
    await expect.poll(() => isVisible(toolbar)).toBe(true)
    await expect(toolbar.getByRole('button', { name: '翻译', exact: true })).toBeEnabled()

    await invoke(app.main, 'hide_selection_toolbar')
    await invoke(app.main, 'set_selection_toolbar_ignored_apps', { apps: [drag.windowClass] })
    expect(await snapshot()).toMatchObject({ last_text: null, ignored_apps: [drag.windowClass.toLowerCase()] })
    await dragText('DragSecond', second)
    await pressSelectionHotkey(second)
    // Observe both trigger paths for longer than the native capture budget.
    const captureDeadline = Date.now() + 2200
    await expect.poll(async () => {
      expect((await snapshot()).last_text).toBeNull()
      expect(await isVisible(toolbar)).toBe(false)
      return Date.now() >= captureDeadline
    }, { timeout: 3500, intervals: [100] }).toBe(true)

    await invoke(app.main, 'set_selection_toolbar_ignored_apps', { apps: [] })
    await pressSelectionHotkey(second)
    await expect.poll(snapshot).toMatchObject({ last_text: second })
    await expect.poll(() => isVisible(toolbar)).toBe(true)
    await screenshot(toolbar, testInfo, 'external-selection-toolbar')
  }
  finally {
    try {
      await fixture?.close()
    }
    finally {
      await app.close()
    }
  }
})

test('native single instance and external shortcut conflict', async () => {
  const testInfo = test.info()
  await seedConfig()
  const holder = spawn('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fileURLToPath(new URL('./hold-hotkey.ps1', import.meta.url)),
  ], { windowsHide: true })
  const stopped = once(holder, 'exit')
  let holderOutput = ''
  const captureOutput = (chunk: Buffer) => {
    holderOutput += String(chunk)
  }
  holder.stdout.on('data', captureOutput)
  holder.stderr.on('data', captureOutput)
  let app: Awaited<ReturnType<typeof openApp>> | undefined
  try {
    await expect.poll(() => holderOutput).toContain('registered')
    app = await openApp(testInfo)
    const { main } = app
    interface Status { kind: string, accelerator: string, failure: string | null }
    const status = async () => (await invoke<Status[]>(main, 'get_global_shortcut_statuses'))
      .find(item => item.kind === 'globalHotkey')
    await expect.poll(status).toMatchObject({ accelerator: occupied, failure: 'unavailable' })
    await openSettings(main)
    const conflict = main.getByRole('status').filter({ hasText: '系统占用' })
    await expect(conflict).toBeVisible()
    await conflict.scrollIntoViewIfNeeded()
    await screenshot(main, testInfo, 'shortcut-conflict')

    await expect(invoke(main, 'set_global_shortcut', {
      kind: 'globalHotkey',
      accelerator: translation,
    })).rejects.toThrow('duplicate')
    await invoke(main, 'set_global_shortcut', { kind: 'globalHotkey', accelerator: replacement })
    await expect(invoke(main, 'set_global_shortcut', {
      kind: 'globalHotkey',
      accelerator: occupied,
    })).rejects.toThrow('unavailable')
    await expect.poll(status).toMatchObject({ accelerator: replacement, failure: null })

    await invoke(main, 'hide_window')
    await expect.poll(() => isVisible(main)).toBe(false)
    const second = app.launchAgain()
    await expect.poll(() => second.exitCode).toBe(0)
    expect(app.processHandle.exitCode).toBeNull()
    await expect.poll(() => isVisible(main)).toBe(true)
  }
  finally {
    holder.stdin.end()
    await stopped
    await app?.close()
  }
})

test('native Todo focus shows tasks, switches positions and restores local transparency', async () => {
  const info = test.info()
  await seedExitNotes()
  const path = resolve(dataDirectory!, 'config.json')
  const config = JSON.parse(await readFile(path, 'utf8'))
  const original = config.desktop_notes[1]
  const today = new Date()
  const date = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-')
  original.content = `- [ ] 提交年度预算\n<!-- ai-ask:todo {"priority":"high","deadline":"${date}"} -->\n- [ ] 核对采购清单\n<!-- ai-ask:todo {"priority":"high"} -->`
  await writeFile(path, JSON.stringify(config))
  let app = await openApp(info)
  try {
    const todo = await findWindow(app.context, 'desktop-note-exit-todo')
    const markdown = await findWindow(app.context, 'desktop-note-exit-markdown')
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    const enabled = app.main.getByRole('checkbox', { name: '重点待办提醒' })
    await expect(enabled).toBeEnabled()
    await expect(enabled).not.toBeChecked()
    await enabled.press('Space')
    const focus = await findWindow(app.context, 'todo-focus')
    await expect(focus.locator('.copy strong')).toHaveText('提交年度预算')
    await expect.poll(() => isVisible(focus)).toBe(true)
    await expect(focus.locator('.detail')).toHaveText('今天到期 · 高优先级')
    await screenshot(focus, info, 'focus-widget')
    await screenshot(app.main, info, 'focus-settings')
    const layout = await focus.evaluate(() => ({
      x: screenX,
      y: screenY,
      width: innerWidth,
      height: innerHeight,
      area: screen.availHeight,
      bottom: screen.height,
    }))
    await writeFile(info.outputPath('focus-layout.json'), JSON.stringify(layout))
    await info.attach('focus-layout', { path: info.outputPath('focus-layout.json'), contentType: 'application/json' })
    if (layout.y >= layout.area)
      expect(layout.y + layout.height).toBeLessThanOrEqual(layout.bottom + 1)
    else
      await expect(app.main.locator('.focus-settings')).toContainText('任务栏空间不足')
    await focus.locator('.next').click()
    await expect(focus.locator('.copy strong')).toHaveText('核对采购清单')
    await focus.locator('.jump').click()
    await expect.poll(() => todo.locator('[data-task-row="1"]').evaluate(el => el.getAnimations().length)).toBeGreaterThan(0)
    const include = app.main.getByRole('checkbox', { name: '参与提醒' })
    await include.uncheck()
    await expect.poll(() => isVisible(focus)).toBe(false)
    await include.check()
    await expect.poll(() => isVisible(focus)).toBe(true)
    await app.main.getByRole('checkbox', { name: '高优先级' }).uncheck()
    await expect(focus.locator('.copy strong')).toHaveText('提交年度预算')
    await expect(focus.locator('.next')).toHaveCount(0)
    await app.main.getByRole('checkbox', { name: '高优先级' }).check()
    await expect(focus.locator('.next')).toHaveCount(1)
    await app.main.locator('.focus-settings [data-position="right"]').click()
    await expect.poll(() => focus.evaluate(() => innerWidth)).toBeGreaterThan(320)
    await screenshot(focus, info, 'focus-edge')
    await app.main.locator('.focus-settings .range input').first().press('ArrowRight')
    const paper = (page: Page) => page.locator('.note-shell').evaluate(el => el.style.getPropertyValue('--paper-strength'))
    await expect.poll(() => paper(markdown)).toBe('95%')
    await todo.locator('.color-dot-btn').click()
    await todo.locator('.paper-slider input').press('End')
    await expect.poll(() => paper(todo)).toBe('40%')
    await screenshot(todo, info, 'focus-transparent')
    const stored = JSON.parse(await readFile(path, 'utf8'))
    expect(stored.desktop_notes.find((n: { id: string }) => n.id === original.id)).toMatchObject({ updatedAt: original.updatedAt, content: original.content })
    await focus.locator('.pause').click()
    await expect.poll(() => isVisible(focus)).toBe(false)
    await app.main.getByRole('button', { name: '恢复提醒', exact: true }).click()
    await expect.poll(() => isVisible(focus)).toBe(true)
    await requestGracefulExit(app)
    await app.close()
    app = await openApp(info)
    const restored = await findWindow(app.context, 'desktop-note-exit-todo')
    await expect.poll(() => paper(restored)).toBe('40%')
    const bar = await findWindow(app.context, 'todo-focus')
    await expect(bar.locator('.copy strong')).toHaveText('提交年度预算')
    await expect.poll(() => bar.evaluate(() => innerWidth)).toBeGreaterThan(320)
    const checks = restored.getByRole('checkbox', { name: '切换完成状态' })
    await checks.first().press('Space')
    await expect(bar.locator('.copy strong')).toHaveText('核对采购清单')
    await checks.last().press('Space')
    await expect.poll(() => isVisible(bar)).toBe(false)
    await requestGracefulExit(app)
  }
  finally {
    await app.close()
  }
})

test('native Todo and Markdown notes survive pause and restart', async () => {
  const testInfo = test.info()
  await seedConfig()
  let app = await openApp(testInfo)
  try {
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    const enabled = app.main.getByRole('checkbox', { name: /启用桌面便签/ })
    await expect(enabled).not.toBeChecked()
    await enabled.press('Space')
    await expect(enabled).toBeChecked()
    const createTodo = app.main.getByRole('button', { name: '新建并钉选待办' })
    await expect(createTodo).toBeEnabled()
    await createTodo.press('Enter')
    const todo = await findWindow(app.context, 'desktop-note-')
    const label = (await getLabel(todo))!
    await addTodo(todo, '检查投影切换后的便签位置')
    await addTodo(todo, '复核翻译结果窗口')
    await addTodo(todo, '删除测试项')
    await todo.getByRole('textbox', { name: '编辑待办事项' }).nth(1).fill('验证翻译和解释结果窗口')
    await todo.getByRole('checkbox', { name: '切换完成状态' }).first().press('Space')
    await todo.getByRole('button', { name: '删除待办事项' }).nth(2).press('Enter')
    await expect(todo.getByRole('textbox', { name: '编辑待办事项' })).toHaveCount(2)
    const priorityButtons = todo.getByRole('button', { name: '优先级', exact: true })
    const deadlineButtons = todo.getByRole('button', { name: '截止日期', exact: true })
    await priorityButtons.nth(1).press('Enter')
    await todo.getByRole('button', { name: '高', exact: true }).press('Enter')
    await deadlineButtons.nth(1).press('Enter')
    await expect(todo.locator('input[type=date]')).toBeVisible()
    await screenshot(todo, testInfo, 'todo-details')
    await todo.locator('input[type=date]').fill('2026-11-20')
    await todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' }).focus()
    await expect(todo.locator('time[datetime="2026-11-20"]')).toBeVisible()
    await screenshot(todo, testInfo, 'todo-note')

    const primaryDisplay = (await displayTopology()).monitors.find(display => display.primary)
    expect(primaryDisplay).toBeDefined()
    const origin = primaryDisplay!.workArea
    const position = { x: origin.x + 180, y: origin.y + 200 }
    const noteId = noteIdFromUrl(todo)
    await invoke(todo, 'plugin:window|set_position', { label, value: { Physical: position } })
    await expect.poll(() => invoke(todo, 'plugin:window|outer_position', { label })).toEqual(position)
    const scale = await invoke<number>(todo, 'plugin:window|scale_factor', { label })
    // 暂停会隐藏窗口，先确认本次移动已写入对应显示器的几何快照。
    await expect.poll(async () => {
      try {
        const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
        const saved = config[`note_bounds_${noteId}`]
        const bounds = saved?.monitorBounds?.[saved.monitor]
        if (!bounds)
          return null
        return {
          x: origin.x + Math.round(bounds.x * scale),
          y: origin.y + Math.round(bounds.y * scale),
        }
      }
      catch {
        return null
      }
    }).toEqual(position)

    await expect(enabled).toBeEnabled()
    await enabled.press('Space')
    await expect.poll(() => isVisible(todo)).toBe(false)
    await expect(enabled).toBeEnabled()
    await enabled.press('Space')
    await expect.poll(() => isVisible(todo)).toBe(true)
    await expect(todo.getByRole('checkbox', { name: '切换完成状态' }).first()).toBeChecked()

    await app.main.getByRole('button', { name: '新建并钉选文档', exact: true }).press('Enter')
    let markdown: Page | undefined
    await expect.poll(async () => {
      for (const page of app.context.pages()) {
        const windowLabel = await getLabel(page)
        if (windowLabel?.startsWith('desktop-note-') && windowLabel !== label) {
          markdown = page
        }
      }
      return Boolean(markdown)
    }).toBe(true)
    await expect(markdown!.locator('.note-shell')).toBeVisible()
    const markdownLabel = (await getLabel(markdown!))!
    await markdown!.locator('.note-preview').dispatchEvent('dblclick')
    await Promise.all([
      markdown!.getByPlaceholder('在这里输入 Markdown 内容…').fill('# Markdown 便签\n\n与待办便签同时保存。'),
      todo.getByRole('textbox', { name: '编辑待办事项' }).nth(1).fill('并发保存时验证翻译和解释窗口'),
    ])
    await markdown!.getByRole('button', { name: '更换颜色' }).focus()
    await expect(markdown!.getByRole('heading', { name: 'Markdown 便签' })).toBeVisible()
    await screenshot(markdown!, testInfo, 'markdown-note')

    await expect.poll(async () => {
      const raw = await readFile(resolve(dataDirectory!, 'config.json'), 'utf8').catch(() => '{}')
      try {
        return JSON.parse(raw).desktop_notes?.map((note: { content: string }) => note.content).join('\n')
      }
      catch {
        return undefined
      }
    }).toMatch(/(?=[\s\S]*- \[x\] 检查投影切换后的便签位置)(?=[\s\S]*并发保存时验证翻译和解释窗口)(?=[\s\S]*# Markdown 便签)/)
    await app.close()
    app = await openApp(testInfo)
    const restored = await findWindow(app.context, label)
    await expect.poll(() => isVisible(restored)).toBe(true)
    await expect.poll(() => invoke(restored, 'plugin:window|outer_position', { label })).toEqual(position)
    await expect(restored.getByRole('checkbox', { name: '切换完成状态' }).first()).toBeChecked()
    await expect(restored.getByRole('combobox', { name: '排序' })).toHaveCount(0)
    await expect(restored.getByRole('checkbox', { name: '隐藏已完成' })).toHaveCount(0)
    await restored.locator('.view-edit-shortcut').press('F2')
    await expect(restored.getByRole('textbox', { name: '编辑待办事项' }).nth(1)).toHaveValue('并发保存时验证翻译和解释窗口')
    await expect(restored.locator('time[datetime="2026-11-20"]')).toBeVisible()
    await restored.getByRole('button', { name: '优先级', exact: true }).nth(1).press('Enter')
    await expect(restored.getByRole('button', { name: '高', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await restored.getByRole('button', { name: '完成编辑' }).press('Enter')
    const restoredMarkdown = await findWindow(app.context, markdownLabel)
    await expect(restoredMarkdown.getByRole('heading', { name: 'Markdown 便签' })).toBeVisible()
    await screenshot(restored, testInfo, 'todo-restored')

    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    const restoreToggle = app.main.getByRole('checkbox', { name: '启用桌面便签' })
    await expect(restoreToggle).toBeChecked()
    await restoreToggle.press('Space')
    await expect.poll(() => isVisible(restored)).toBe(false)
    const todoCard = app.main.locator('.note-card').filter({ hasText: '检查投影切换后的便签位置' })
    await todoCard.getByRole('button', { name: '打开', exact: true }).press('Enter')
    await expect(restoreToggle).toBeChecked()
    await expect.poll(() => isVisible(restored)).toBe(true)
  }
  finally {
    await app.close()
  }
})

test('native immediate exit saves both editors, drafts, visibility and last geometry', async () => {
  const testInfo = test.info()
  await seedExitNotes()
  let app = await openApp(testInfo)
  const markdownLabel = 'desktop-note-exit-markdown'
  const todoLabel = 'desktop-note-exit-todo'
  const finalMarkdown = '# 最后一次输入\n\n立即退出也应完整保存。'
  const finalTask = '退出时提交尚未按回车的待办草稿'
  const position = { x: 190, y: 220 }
  const size = { width: 370, height: 330 }
  const todoPosition = { x: 590, y: 240 }
  let lateEditorError: string | null = null
  try {
    const markdown = await findWindow(app.context, markdownLabel)
    const todo = await findWindow(app.context, todoLabel)
    const scale = await invoke<number>(markdown, 'plugin:window|scale_factor', { label: markdownLabel })
    const physicalSize = { width: Math.round(size.width * scale), height: Math.round(size.height * scale) }
    await expect(markdown.locator('.note-shell')).toBeVisible()
    await expect(todo.locator('.todo-editor')).toBeVisible()
    await app.main.exposeFunction('recordEditorOpenError', (error: string) => {
      lateEditorError = error
    })
    await app.main.evaluate(() => {
      const target = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, payload?: Record<string, unknown>) => Promise<unknown>
          callbacks: Map<number, (value: unknown) => unknown>
        }
        recordEditorOpenError: (error: string) => Promise<void>
      }
      let listenerReadyAt: number | undefined
      for (const [id, callback] of target.__TAURI_INTERNALS__.callbacks) {
        target.__TAURI_INTERNALS__.callbacks.set(id, async (value) => {
          if ((value as { event?: string } | null)?.event === 'app-before-exit') {
            // 模拟原生窗口已创建，而首次保存通知发出时页面监听尚未就绪。
            listenerReadyAt ??= performance.now() + 200
            if (performance.now() < listenerReadyAt)
              return
            const error = await target.__TAURI_INTERNALS__.invoke('ensure_desktop_note_window', {
              payload: { noteId: 'late-editor-during-exit', bounds: { x: 120, y: 120, width: 320, height: 280 }, activate: false },
            }).then(() => 'Unexpectedly opened a late editor', error => String(error))
            await target.recordEditorOpenError(error)
          }
          return callback(value)
        })
      }
    })
    await todo.locator('.view-edit-shortcut').press('F2')
    await markdown.locator('.note-preview').dispatchEvent('dblclick')

    // Wait only for initial monitor identification; final edits below never wait for autosave.
    await expect.poll(async () => {
      await invoke(markdown, 'plugin:window|set_position', {
        label: markdownLabel,
        value: { Physical: { x: 180, y: 200 } },
      })
      const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
      return config['note_bounds_exit-markdown']?.monitor
    }, { intervals: [350, 650, 1000] }).toBeTruthy()
    await invoke(markdown, 'plugin:window|set_position', { label: markdownLabel, value: { Physical: position } })
    await invoke(markdown, 'plugin:window|set_size', { label: markdownLabel, value: { Logical: size } })
    await invoke(todo, 'plugin:window|set_position', { label: todoLabel, value: { Physical: todoPosition } })
    await Promise.all([
      markdown.getByPlaceholder('在这里输入 Markdown 内容…').fill(finalMarkdown),
      todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' }).fill(finalTask),
    ])
    await requestGracefulExit(app)
    expect(lateEditorError).toContain('exit is in progress')
    await testInfo.attach('late-editor-during-exit', { body: JSON.stringify({ error: lateEditorError }), contentType: 'application/json' })
    const saved = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
    expect(saved.desktop_notes.find((note: { id: string }) => note.id === 'exit-markdown')).toMatchObject({ content: finalMarkdown, visible: true })
    expect(saved.desktop_notes.find((note: { id: string }) => note.id === 'exit-todo')).toMatchObject({ content: expect.stringContaining(finalTask), visible: true })
    expect(saved.desktop_notes.find((note: { id: string }) => note.id === 'exit-hidden')).toMatchObject({ visible: false })
    await app.close()
    app = await openApp(testInfo)
    const restoredMarkdown = await findWindow(app.context, markdownLabel)
    const restoredTodo = await findWindow(app.context, todoLabel)
    await expect(restoredMarkdown.getByRole('heading', { name: '最后一次输入' })).toBeVisible()
    await expect(restoredTodo.locator('.todo-text')).toHaveText(['退出前任务', finalTask])
    await expect.poll(() => invoke(restoredMarkdown, 'plugin:window|outer_position', { label: markdownLabel })).toEqual(position)
    await expect.poll(() => invoke(restoredMarkdown, 'plugin:window|inner_size', { label: markdownLabel })).toEqual(physicalSize)
    await expect.poll(() => invoke(restoredTodo, 'plugin:window|outer_position', { label: todoLabel })).toEqual(todoPosition)
    expect(await Promise.all(app.context.pages().map(getLabel))).not.toContain('desktop-note-exit-hidden')
    await screenshot(restoredMarkdown, testInfo, 'immediate-exit-markdown-restored')
    await screenshot(restoredTodo, testInfo, 'immediate-exit-todo-draft-restored')
  }
  finally {
    await app.close()
  }
})

test('native sticky note close confirmation keeps the window or saves the draft', async () => {
  const testInfo = test.info()
  await seedExitNotes()
  const app = await openApp(testInfo)
  try {
    const todo = await findWindow(app.context, 'desktop-note-exit-todo')
    await todo.locator('.view-edit-shortcut').press('F2')
    const draft = '确认关闭时保存待办草稿'
    const input = todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' })
    await input.fill(draft)
    const close = todo.locator('.note-header').getByRole('button', { name: '关闭', exact: true })
    const dialog = todo.getByRole('dialog', { name: /关闭这张便签/ })
    await close.click()
    await expect(dialog).toBeVisible()
    const cancel = dialog.getByRole('button', { name: '取消', exact: true })
    await expect(cancel).toBeFocused()
    await cancel.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(input).toHaveValue(draft)
    const before = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
    expect(before.desktop_notes.find((note: { id: string }) => note.id === 'exit-todo').visible).toBe(true)
    await close.click()
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await expect.poll(() => todo.isClosed()).toBe(true)
    const after = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
    expect(after.desktop_notes.find((note: { id: string }) => note.id === 'exit-todo')).toMatchObject({
      content: expect.stringContaining(draft),
      visible: false,
    })
  }
  finally {
    await app.close()
  }
})

test('native failed editor acknowledgement cancels exit and a retry preserves the latest input', async () => {
  const testInfo = test.info()
  await seedExitNotes()
  let app = await openApp(testInfo)
  const markdownLabel = 'desktop-note-exit-markdown'
  const latest = '# 保存失败后继续编辑\n\n这段输入必须保留。'
  try {
    const markdown = await findWindow(app.context, markdownLabel)
    await expect(markdown.locator('.note-shell')).toBeVisible()
    await markdown.locator('.note-preview').dispatchEvent('dblclick')
    await markdown.evaluate(() => {
      const target = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>
          callbacks: Map<number, (value: unknown) => unknown>
        }
        restorePersistence?: () => void
      }
      // Tauri's invoke property is immutable. Intercept only this editor's exit
      // event callback to exercise a genuine negative native acknowledgement.
      const originals = new Map(target.__TAURI_INTERNALS__.callbacks)
      for (const [id, callback] of originals) {
        target.__TAURI_INTERNALS__.callbacks.set(id, (value) => {
          const event = value as { event?: string, payload?: { requestId: number } } | null
          if (event?.event === 'app-before-exit' && event.payload) {
            return target.__TAURI_INTERNALS__.invoke('complete_exit_flush', {
              requestId: event.payload.requestId,
              error: 'E2E simulated editor save failure',
            })
          }
          return callback(value)
        })
      }
      target.restorePersistence = () => {
        for (const [id, callback] of originals) {
          if (target.__TAURI_INTERNALS__.callbacks.has(id))
            target.__TAURI_INTERNALS__.callbacks.set(id, callback)
        }
      }
    })
    await markdown.getByPlaceholder('在这里输入 Markdown 内容…').fill(latest)
    await invoke(app.main, 'request_app_exit')
    await expect(markdown.getByRole('alert')).toContainText('已取消关闭')
    expect(app.processHandle.exitCode).toBeNull()
    await expect(markdown.locator('.note-shell')).not.toHaveAttribute('inert')
    await screenshot(markdown, testInfo, 'exit-cancelled-after-save-failure')
    await markdown.evaluate(() => (window as unknown as { restorePersistence: () => void }).restorePersistence())
    await requestGracefulExit(app)
    await app.close()
    app = await openApp(testInfo)
    const restored = await findWindow(app.context, markdownLabel)
    await expect(restored.getByRole('heading', { name: '保存失败后继续编辑' })).toBeVisible()
    await expect(restored.locator('.note-preview')).toContainText('这段输入必须保留。')
  }
  finally {
    await app.close()
  }
})

test('native note patches refuse to overwrite a malformed notebook', async () => {
  await seedConfig()
  const path = resolve(dataDirectory!, 'config.json')
  const config = JSON.parse(await readFile(path, 'utf8'))
  const invalid = { unexpected: [{ id: 'preserved', content: '保留原始内容' }] }
  config.desktop_notes = invalid
  await writeFile(path, JSON.stringify(config))
  const app = await openApp(test.info())
  try {
    const patches = [{ noteId: 'new', updates: { createdAt: 1, updatedAt: 1, deletedAt: null } }]
    await expect(invoke(app.main, 'persist_desktop_note_patches', { patches })).rejects.toThrow('Desktop notes storage is invalid')
    await requestGracefulExit(app)
    expect(JSON.parse(await readFile(path, 'utf8')).desktop_notes).toEqual(invalid)
  }
  finally {
    await app.close()
  }
})

test('native sticky storage initialization failures can retry without losing the saved note', async () => {
  const testInfo = test.info()
  await seedExitNotes()
  const app = await openApp(testInfo)
  const draft = '恢复初始化后立即退出的待办草稿'
  try {
    const note = await findWindow(app.context, 'desktop-note-exit-todo')
    await expect(note.locator('.todo-editor')).toBeVisible()
    await note.addInitScript(() => {
      const target = window as unknown as { failNoteRead: boolean, failedNoteReads: number }
      target.failNoteRead = true
      target.failedNoteReads = 0
      const originalFetch = window.fetch.bind(window)
      window.fetch = async (input, options) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href)
        if (url.hostname === 'ipc.localhost' && decodeURIComponent(url.pathname) === '/plugin:store|get'
          && typeof options?.body === 'string' && JSON.parse(options.body).key === 'desktop_notes' && target.failNoteRead) {
          target.failedNoteReads++
          return new Response(JSON.stringify('E2E simulated sticky note read failure'), {
            headers: { 'Content-Type': 'application/json', 'Tauri-Response': 'error' },
          })
        }
        return originalFetch(input, options)
      }
    })
    await note.reload()
    await expect(note.getByRole('button', { name: '重试', exact: true })).toBeVisible()
    expect(await note.evaluate(() => (window as unknown as { failedNoteReads: number }).failedNoteReads)).toBeGreaterThan(0)
    await note.evaluate(async () => {
      const target = window as unknown as {
        exitSaveFailure?: boolean
        __TAURI_INTERNALS__: {
          invoke: (command: string, payload: Record<string, unknown>) => Promise<unknown>
          transformCallback: (callback: () => void) => number
        }
      }
      await target.__TAURI_INTERNALS__.invoke('plugin:event|listen', {
        event: 'app-exit-failed',
        target: { kind: 'Any' },
        handler: target.__TAURI_INTERNALS__.transformCallback(() => {
          target.exitSaveFailure = true
        }),
      })
    })
    await invoke(app.main, 'request_app_exit')
    await expect.poll(() => note.evaluate(() => (window as unknown as { exitSaveFailure?: boolean }).exitSaveFailure)).toBe(true)
    expect(app.processHandle.exitCode).toBeNull()
    const savedBeforeRetry = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
    expect(savedBeforeRetry.desktop_notes.find((entry: { id: string }) => entry.id === 'exit-todo').content).toBe('- [ ] 退出前任务')
    await screenshot(note, testInfo, 'sticky-initialization-failed-with-retry')
    await note.evaluate(() => {
      const target = window as unknown as { failNoteRead: boolean }
      target.failNoteRead = false
    })
    await note.getByRole('button', { name: '重试', exact: true }).press('Enter')
    await expect(note.locator('.todo-text')).toHaveText(['退出前任务'])
    await note.locator('.view-edit-shortcut').press('F2')
    await note.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' }).fill(draft)
    await requestGracefulExit(app)
    const saved = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
    expect(saved.desktop_notes.find((entry: { id: string }) => entry.id === 'exit-todo').content).toContain(draft)
  }
  finally {
    await app.close()
  }
})

test('native settings navigation keeps notes and sync accessible in compact windows', async () => {
  const testInfo = test.info()
  await seedExitNotes()
  const app = await openApp(testInfo)
  try {
    const page = app.main
    await expect(page.locator('.welcome .providers button').first()).toBeVisible()
    await screenshot(page, testInfo, 'home')
    await openSettings(page)
    await screenshot(page, testInfo, 'general')
    const navigation = page.getByRole('navigation', { name: '设置' })
    const divider = page.locator('.settings-layout [role=separator]').first()
    await expect(page.locator('.settings-layout [data-toggle-pane]:visible')).toHaveCount(0)
    await divider.press('ArrowRight')
    await expect(divider).toHaveAttribute('aria-valuenow', '212')
    await page.getByRole('button', { name: '收起设置导航' }).click()
    await expect(navigation.getByRole('button', { name: '通用' })).toBeVisible()
    await expect(page.locator('.settings-sidebar')).toHaveCSS('width', '56px')
    await expect(page.locator('.settings-layout [data-toggle-pane]:visible')).toHaveCount(0)
    await screenshot(page, testInfo, 'settings-folded')
    await page.getByRole('button', { name: '展开设置导航' }).click()
    await expect(divider).toHaveAttribute('aria-valuenow', '212')
    await navigation.getByRole('button', { name: /桌面便签/ }).press('Enter')
    await expect(page.locator('.note-card')).toHaveCount(2)
    await screenshot(page, testInfo, 'notes')
    const cdp = await app.context.newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 620, height: 480, deviceScaleFactor: 1, mobile: false })
    const panel = page.locator('.settings-main')
    await expect.poll(() => panel.evaluate(node => node.scrollWidth <= node.clientWidth && node.clientHeight > 300)).toBe(true)
    await page.getByRole('button', { name: '账号与同步', exact: true }).press('Enter')
    await expect(page.getByRole('checkbox', { name: '启用同步', exact: true })).toBeInViewport()
    await screenshot(page, testInfo, 'compact-sync')
    await navigation.getByRole('button', { name: /通用/ }).press('Enter')
    await expect(panel.getByRole('combobox').first()).toBeInViewport()
    for (const section of await navigation.getByRole('button').all()) {
      await section.press('Enter')
      await expect.poll(() => panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await navigation.getByRole('button', { name: /通用/ }).press('Enter')
    await page.locator('[data-themes]').click()
    await page.locator('[data-palette="dark"]').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
    for (const [index, section] of (await navigation.getByRole('button').all()).entries()) {
      await section.press('Enter')
      await screenshot(page, testInfo, `dark-settings-${index}`)
    }
    await cdp.detach()
  }
  finally {
    await app.close()
  }
})

test('native Hai authentication and two-device synchronization use the operating system vault', async () => {
  test.setTimeout(120_000)
  const testInfo = test.info()
  const server = await openSyncServer(testInfo)
  const otherDevice = apiClient.create(syncContract)
  const email = `native-${Date.now()}@example.test`
  const password = 'OnlyForNativeTests123!'
  let app: Awaited<ReturnType<typeof openApp>> | undefined
  try {
    await seedConfig()
    app = await openApp(testInfo)
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /账号与同步/ }).press('Enter')
    await app.main.locator('.auth-tabs').getByRole('button', { name: '注册', exact: true }).press('Enter')
    const register = app.main.locator('.auth-form .btn-primary')
    await expect(register).toBeEnabled()
    await expect(app.main.getByRole('textbox', { name: 'Hai 同步服务地址' })).toHaveCount(0)
    await app.main.getByPlaceholder('输入邮箱地址').fill(email)
    await app.main.getByPlaceholder('输入密码').fill(password)
    await register.press('Enter')
    await expect(app.main.getByRole('button', { name: '退出登录', exact: true })).toBeVisible()
    await expect(app.main.locator('.status-box')).toContainText(`已登录：${email}`)

    const syncToggle = app.main.locator('.setting-item').filter({ has: app.main.getByText('启用同步', { exact: true }) }).getByRole('checkbox')
    await syncToggle.press('Space')
    await expect(syncToggle).toBeChecked()
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    await app.main.getByRole('checkbox', { name: '启用桌面便签' }).press('Space')
    const create = app.main.getByRole('button', { name: '新建并钉选文档', exact: true })
    await expect(create).toBeEnabled()
    await create.press('Enter')
    let note = await findWindow(app.context, 'desktop-note-')
    await expect(note.locator('.note-shell')).toBeVisible()
    await note.locator('.note-preview').dispatchEvent('dblclick')
    const localContent = '# 原生窗口上传\n\n验证 Hai API、CORS 和安全凭据。'
    await note.getByPlaceholder('在这里输入 Markdown 内容…').fill(localContent)
    const noteId = noteIdFromUrl(note)!

    checked(await otherDevice.init({ baseUrl: server.url, auth: { storage: apiClient.tokenStorage.memory(), terminalType: 'web' } }))
    checked(await apiClient.createAuthActions(otherDevice).login({ identifier: email, password }))
    let remote = checked(await otherDevice.notes.list({})).find(row => row.id === noteId)
    await expect.poll(async () => {
      remote = checked(await otherDevice.notes.list({})).find(row => row.id === noteId)
      return remote?.content
    }, { timeout: 25_000 }).toBe(localContent)
    expect(remote?.bounds).toEqual({ visible: true })
    const noteLabel = (await getLabel(note))!
    await requestGracefulExit(app)
    await app.close()
    app = await openApp(testInfo)
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /账号与同步/ }).press('Enter')
    await expect(app.main.getByRole('button', { name: '退出登录', exact: true })).toBeVisible()
    note = await findWindow(app.context, noteLabel)
    // 仅移除隔离服务的测试凭据，模拟另一台电脑保留便签但丢失登录会话。
    await expect(note.locator('.sync-indicator')).toHaveText('已同步')
    await invoke(app.main, 'clear_cloud_tokens', { serverUrl: server.url })
    await requestGracefulExit(app)
    await app.close()
    app = await openApp(testInfo)
    note = await findWindow(app.context, noteLabel)
    await expect(note.locator('.sync-indicator')).toHaveText('同步已暂停，请登录')
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /账号与同步/ }).press('Enter')
    await expect(app.main.locator('.sync-link')).toHaveText('同步已暂停，请登录')
    await app.main.getByPlaceholder('输入邮箱地址').fill(email)
    await app.main.getByPlaceholder('输入密码').fill(password)
    await app.main.locator('.auth-form .btn-primary').press('Enter')
    await expect(app.main.getByRole('button', { name: '退出登录', exact: true })).toBeVisible()
    await expect(note.locator('.sync-indicator')).toHaveText('已同步')
    const remoteContent = '# 第二设备更新\n\n原生便签应自动刷新。'
    const updated = { ...remote!, content: remoteContent, updated_at: Math.max(Date.now(), remote!.updated_at + 1) }
    checked(await otherDevice.notes.reconcile({ notes: [{ ...updated, expected_updated_at: remote!.updated_at }] }))
    // 第二端改动后不点“立即同步”，同时验证普通便签和待办能自动拉取。
    await note.getByRole('button', { name: '更换颜色' }).focus()
    await expect(note.getByRole('heading', { name: '第二设备更新' })).toBeVisible({ timeout: 25_000 })
    await screenshot(note, testInfo, 'hai-second-device-update')
    await screenshot(app.main, testInfo, 'hai-native-authenticated-sync')

    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    const createTodo = app.main.getByRole('button', { name: '新建并钉选待办', exact: true })
    await expect(createTodo).toBeEnabled()
    await createTodo.press('Enter')
    let todo: Page | undefined
    await expect.poll(async () => {
      for (const page of app!.context.pages()) {
        const label = await getLabel(page)
        if (label?.startsWith('desktop-note-') && label !== noteLabel)
          todo = page
      }
      return Boolean(todo)
    }).toBe(true)
    const rootTask = '同步后的发布检查'
    const childTask = '检查附件'
    const additionalChild = '第二台设备补充检查项'
    const uploadedTodoContent = [
      `- [ ] ${rootTask}`,
      '  <!-- ai-ask:todo {"priority":"high","deadline":"2026-12-21"} -->',
      `  - [x] ${childTask}`,
    ].join('\n')
    await todo!.locator('.view-edit-shortcut').press('F2')
    const newTodoInput = todo!.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' })
    await newTodoInput.fill(uploadedTodoContent)
    await newTodoInput.press('Enter')
    await todo!.getByRole('button', { name: '完成编辑' }).click()
    await todo!.locator('.note-header').hover()
    await todo!.mouse.move(-1, 10)
    const todoId = noteIdFromUrl(todo!)!
    const todoLabel = (await getLabel(todo!))!
    let remoteTodo = checked(await otherDevice.notes.list({})).find(row => row.id === todoId)
    await expect.poll(async () => {
      remoteTodo = checked(await otherDevice.notes.list({})).find(row => row.id === todoId)
      return remoteTodo
    }, { timeout: 25_000 }).toMatchObject({
      content: uploadedTodoContent,
      bounds: { visible: true, kind: 'todo' },
    })

    const updatedTodo = {
      ...remoteTodo!,
      content: [
        `- [x] ${rootTask}`,
        '  <!-- ai-ask:todo {"priority":"normal","deadline":"2026-12-24"} -->',
        `  - [ ] ${childTask}`,
        `  - [ ] ${additionalChild}`,
      ].join('\n'),
      updated_at: Math.max(Date.now(), remoteTodo!.updated_at + 1),
    }
    const remoteCreatedTask = '第二台设备新建的便签任务'
    const remoteCreatedTodo = {
      ...updatedTodo,
      id: 'native-created-by-second-device',
      content: `- [ ] ${remoteCreatedTask}`,
      created_at: updatedTodo.updated_at,
    }
    checked(await otherDevice.notes.reconcile({ notes: [
      { ...updatedTodo, expected_updated_at: remoteTodo!.updated_at },
      { ...remoteCreatedTodo, expected_updated_at: null },
    ] }))
    await expect(todo!.locator('.todo-items .todo-text')).toHaveText([rootTask, childTask, additionalChild], { timeout: 25_000 })
    await expect(todo!.locator('[data-task-depth="1"] .todo-text')).toHaveText([childTask, additionalChild])
    const completion = todo!.getByRole('checkbox', { name: '切换完成状态' })
    await expect(completion.first()).toBeChecked()
    await expect(completion.nth(1)).not.toBeChecked()
    await expect(todo!.locator('[data-priority="normal"]')).toBeVisible()
    await expect(todo!.locator('time[datetime="2026-12-24"]')).toBeVisible()
    const downloadedTodo = await findWindow(app.context, `desktop-note-${remoteCreatedTodo.id}`)
    await expect(downloadedTodo.locator('.todo-items .todo-text')).toHaveText([remoteCreatedTask])

    const unfinishedTask = '远端隐藏时尚未提交的本机草稿'
    await todo!.locator('.view-edit-shortcut').press('F2')
    await newTodoInput.fill(unfinishedTask)
    await todo!.getByRole('button', { name: '关闭', exact: true }).press('Enter')
    await expect(todo!.getByRole('dialog', { name: /关闭这张便签/ })).toBeVisible()
    checked(await otherDevice.notes.reconcile({ notes: [{
      ...updatedTodo,
      expected_updated_at: updatedTodo.updated_at,
      bounds: { ...updatedTodo.bounds, visible: false },
      updated_at: Math.max(Date.now(), updatedTodo.updated_at + 1),
    }] }))
    await app.main.getByRole('button', { name: /账号与同步/ }).press('Enter')
    let synchronize = app.main.getByRole('button', { name: '立即同步', exact: true })
    await expect(synchronize).toBeEnabled()
    await synchronize.press('Enter')
    await expect.poll(() => todo!.isClosed()).toBe(true)
    const hidden = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
    expect(hidden.desktop_notes.find((item: { id: string }) => item.id === todoId)).toMatchObject({
      content: expect.stringContaining(unfinishedTask),
      visible: false,
    })
    await requestGracefulExit(app)
    await app.close()
    app = await openApp(testInfo)
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /账号与同步/ }).press('Enter')
    await expect(app.main.getByRole('button', { name: '退出登录', exact: true })).toBeVisible()
    expect(await Promise.all(app.context.pages().map(getLabel))).not.toContain(todoLabel)
    await app.main.locator('[data-knowledge]').click()
    await app.main.locator('.entry').filter({ hasText: rootTask }).click()
    await app.main.locator('[data-pin]').click()
    const reopenedTodo = await findWindow(app.context, todoLabel)
    await expect(reopenedTodo.locator('.todo-items .todo-text')).toHaveText([rootTask, childTask, additionalChild, unfinishedTask])
    await screenshot(reopenedTodo, testInfo, 'hai-remote-hide-draft-restored')
    note = await findWindow(app.context, noteLabel)
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /账号与同步/ }).press('Enter')
    synchronize = app.main.getByRole('button', { name: '立即同步', exact: true })

    const deletedAt = Math.max(Date.now(), updated.updated_at + 1)
    checked(await otherDevice.notes.reconcile({ notes: [{ ...updated, expected_updated_at: updated.updated_at, deleted_at: deletedAt, updated_at: deletedAt }] }))
    await expect(synchronize).toBeEnabled()
    await synchronize.press('Enter')
    await expect.poll(() => note.isClosed()).toBe(true)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    await expect(app.main.locator('.note-card')).toHaveCount(2)
    await expect(app.main.locator('.note-card').filter({ hasText: remoteCreatedTask })).toHaveCount(1)

    // 不点立即同步。另一端删除时，仍在编辑框里的草稿必须进入单独的冲突副本。
    const unsaved = '删除时还在输入的待办'
    await reopenedTodo.locator('.view-edit-shortcut').press('F2')
    await reopenedTodo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' }).fill(unsaved)
    const prior = checked(await otherDevice.notes.list({})).find(row => row.id === todoId)!
    const removedAt = Math.max(Date.now(), prior.updated_at + 1)
    checked(await otherDevice.notes.reconcile({ notes: [{ ...prior, expected_updated_at: prior.updated_at, deleted_at: removedAt, updated_at: removedAt }] }))
    await expect.poll(() => reopenedTodo.isClosed(), { timeout: 15_000 }).toBe(true)
    await expect.poll(async () => {
      const rows = checked(await otherDevice.notes.list({}))
      return rows.filter(row => row.id !== todoId && row.deleted_at === null && row.content.includes(unsaved)).length
    }, { timeout: 15_000 }).toBe(1)

    const modelSettings = app.main.locator('.settings-sidebar').getByRole('button', { name: /AI平台/ })
    const accountSettings = app.main.getByRole('button', { name: /账号与同步/ })
    await modelSettings.press('Enter')
    await app.main.getByRole('button', { name: '添加平台', exact: true }).press('Enter')
    const platformForm = app.main.getByRole('dialog')
    const localModel = '本机新增的同步模型平台'
    const modelUrl = 'https://model.example.test/chat'
    await platformForm.getByRole('textbox', { name: /平台名称/ }).fill(localModel)
    await platformForm.locator('#platform-url').fill(modelUrl)
    const preload = platformForm.getByRole('checkbox', { name: '预加载', exact: true })
    await preload.press('Space')
    await expect(preload).toBeChecked()
    await platformForm.getByRole('button', { name: '添加平台', exact: true }).press('Enter')
    const modelCard = app.main.locator('.platform-card').filter({ hasText: localModel })
    await expect(modelCard).toBeVisible()
    const modelOrder = modelCard.locator('.order-number')
    const localOrder = Number(await modelOrder.textContent()) - 1
    await modelCard.getByRole('button', { name: '上移', exact: true }).press('Enter')
    await expect(modelOrder).toHaveText(String(localOrder))
    const chatGpt = app.main.locator('.platform-card').filter({ has: app.main.getByText('ChatGPT', { exact: true }) })
    const enabled = chatGpt.getByRole('checkbox').first()
    await enabled.press('Space')
    await expect(enabled).not.toBeChecked()
    const platformRows = async () => checked(await otherDevice.platforms.reconcile({ changes: [] }))
    await expect.poll(platformRows, { timeout: 25_000 }).toEqual(expect.arrayContaining([
      expect.objectContaining({ settings: expect.objectContaining({ isCustom: true, name: localModel, url: modelUrl, enabled: true, preload: true, sortOrder: localOrder }) }),
      expect.objectContaining({ id: 'chatgpt', settings: expect.objectContaining({ isCustom: false, enabled: false }) }),
    ]))
    const syncedModel = (await platformRows()).find(row => row.settings?.isCustom && row.settings.name === localModel)!
    const remoteModel = '第二台设备新增的同步模型平台'
    const remotePlatform = {
      id: 'custom_from_second_device',
      updatedAt: Date.now(),
      settings: { isCustom: true as const, name: remoteModel, url: modelUrl, sortOrder: 1, enabled: true, preload: false },
    }
    checked(await otherDevice.platforms.reconcile({ changes: [{ ...remotePlatform, expectedUpdatedAt: null }] }))
    await accountSettings.press('Enter')
    await expect(synchronize).toBeEnabled()
    await synchronize.press('Enter')
    await modelSettings.press('Enter')
    await expect(app.main.locator('.platform-card').filter({ hasText: remoteModel })).toBeVisible()
    checked(await otherDevice.platforms.reconcile({ changes: [{
      ...syncedModel,
      expectedUpdatedAt: syncedModel.updatedAt,
      updatedAt: Math.max(Date.now(), syncedModel.updatedAt + 1),
      settings: null,
    }] }))
    await accountSettings.press('Enter')
    await expect(synchronize).toBeEnabled()
    await synchronize.press('Enter')
    await modelSettings.press('Enter')
    await expect(modelCard).toHaveCount(0)
    await accountSettings.press('Enter')

    const rawConfig = await readFile(resolve(dataDirectory!, 'config.json'), 'utf8')
    expect(rawConfig).not.toContain(password)
    expect(rawConfig).not.toContain('accessToken')
    expect(rawConfig).not.toContain('refreshToken')
    const signOut = app.main.getByRole('button', { name: '退出登录', exact: true })
    await expect(signOut).toBeEnabled()
    await signOut.press('Enter')
    await expect(app.main.locator('.auth-form')).toBeVisible()
    await expect.poll(async () => await invoke(app!.main, 'read_cloud_tokens', { serverUrl: server.url }) === null).toBe(true)
    await modelSettings.press('Enter')
    await expect(app.main.locator('.platform-card').filter({ hasText: remoteModel })).toHaveCount(0)
    await expect(chatGpt.getByRole('checkbox').first()).toBeChecked()
  }
  finally {
    if (app) {
      await invoke(app.main, 'clear_cloud_tokens', { serverUrl: server.url }).catch(() => {})
      await app.close()
    }
    await otherDevice.close()
    await server.close()
  }
})

test('native Todo sorts, hides completed tasks and persists manual ordering', async () => {
  await requireInputDesktop()
  const testInfo = test.info()
  await seedConfig()
  let app = await openApp(testInfo)
  let probe: Awaited<ReturnType<typeof openDesktopProbe>> | undefined
  try {
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    await app.main.getByRole('checkbox', { name: '启用桌面便签' }).press('Space')
    const create = app.main.getByRole('button', { name: '新建并钉选待办' })
    await expect(create).toBeEnabled()
    await create.press('Enter')
    const todo = await findWindow(app.context, 'desktop-note-')
    const label = (await getLabel(todo))!
    const first = '整理周报'
    const second = '提交审核'
    const third = '确认演示设备'
    const fourth = '已完成的准备工作'
    for (const text of [first, fourth, second, third]) {
      await addTodo(todo, text)
    }
    const rows = todo.locator('.todo-items > li')
    const taskValues = (page: Page) => page.getByRole('textbox', { name: '编辑待办事项' }).evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))
    const order = (expected: string[], page = todo) => expect.poll(() => taskValues(page)).toEqual(expected)
    async function priority(index: number, value: string) {
      await rows.nth(index).getByRole('button', { name: '优先级', exact: true }).press('Enter')
      await todo.getByRole('button', { name: value, exact: true }).press('Enter')
    }
    async function deadline(index: number, value: string) {
      await rows.nth(index).getByRole('button', { name: '截止日期', exact: true }).press('Enter')
      await todo.locator('input[type=date]').fill(value)
    }

    await rows.nth(1).getByRole('checkbox', { name: '切换完成状态' }).check()
    await priority(0, '低')
    await priority(2, '高')
    await deadline(2, '2026-11-20')
    await deadline(3, '2026-11-25')
    const due = rows.nth(2).locator('.due-badge')
    await expect(due).toHaveText(/(超期|剩余) \d+ 天|今天到期/)
    await rows.nth(2).getByRole('checkbox', { name: '切换完成状态' }).check()
    await expect(due).toHaveCount(0)
    await rows.nth(2).getByRole('checkbox', { name: '切换完成状态' }).uncheck()
    const hidden = todo.getByRole('checkbox', { name: '隐藏已完成' })
    const sort = todo.getByRole('combobox', { name: '排序' })
    await hidden.check()
    await order([first, second, third])
    await sort.selectOption('priority')
    await order([second, first, third])
    await screenshot(todo, testInfo, 'todo-priority-and-filter')
    await sort.press('End')
    await expect(sort).toHaveValue('deadline')
    await order([second, third, first])
    await screenshot(todo, testInfo, 'todo-deadline')

    await sort.selectOption('manual')
    await order([first, second, third])
    const reorder = todo.getByRole('button', { name: '拖动排序，或用上下方向键移动' })
    await invoke(app.main, 'hide_window')
    probe = await openDesktopProbe(app.processHandle.pid!)
    // 仅为原生拖动暴露隔离测试便签，避免其他窗口截获鼠标。桌面层级另有独立用例。
    await invoke(todo, 'plugin:window|set_always_on_top', { label, value: true })
    await todo.bringToFront()
    await probe.inspect('FocusNote')
    if (await todo.locator('.todo-editor').getAttribute('data-editing') === 'false')
      await todo.locator('.view-edit-shortcut').press('F2')
    await expect(reorder.last()).toBeEnabled()
    const [source, target, scale] = await Promise.all([
      reorder.last().boundingBox(),
      rows.first().boundingBox(),
      todo.evaluate(() => window.devicePixelRatio),
    ])
    expect(source).not.toBeNull()
    expect(target).not.toBeNull()
    const point = (x: number, y: number) => ({ x: Math.round(x * scale), y: Math.round(y * scale) })
    await screenshot(todo, testInfo, 'todo-manual-before-drag')
    await probe.inspect('DragNote', undefined, {
      from: point(source!.x + source!.width / 2, source!.y + source!.height / 2),
      to: point(target!.x + target!.width / 2, target!.y + target!.height * 0.15),
    })
    if (await todo.locator('.todo-editor').getAttribute('data-editing') === 'true')
      await todo.getByRole('button', { name: '完成编辑' }).press('Enter')
    await invoke(todo, 'plugin:window|set_always_on_top', { label, value: false })
    await expect(todo.locator('span.todo-text')).toHaveText([third, first, second])
    await probe.close()
    probe = undefined
    await todo.locator('.view-edit-shortcut').press('F2')
    await reorder.last().press('ArrowUp')
    await order([third, second, first])
    await hidden.uncheck()
    await order([third, second, first, fourth])
    await hidden.check()
    await sort.selectOption('deadline')
    const viewOrder = (page: Page) => expect(page.locator('.todo-items > li .todo-text')).toHaveText([second, third, first])
    await todo.getByRole('button', { name: '完成编辑' }).press('Enter')
    await viewOrder(todo)

    const noteId = noteIdFromUrl(todo)
    await expect.poll(async () => {
      try {
        const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
        return {
          preferences: config[`note_todo_preferences_${noteId}`],
          order: config.desktop_notes?.find((note: { id: string }) => note.id === noteId)?.content.match(/^- \[[ x]\] (.+)$/gm),
        }
      }
      catch {
        // Store保存期间磁盘快照可能短暂未写完；最终状态仍须在原超时内匹配。
        return null
      }
    }).toEqual({
      preferences: { sort: 'deadline', hideCompleted: true },
      order: [`- [ ] ${third}`, `- [ ] ${second}`, `- [ ] ${first}`, `- [x] ${fourth}`],
    })
    await app.close()
    app = await openApp(testInfo)
    const restored = await findWindow(app.context, label)
    await expect(restored.getByRole('checkbox', { name: '隐藏已完成' })).toHaveCount(0)
    await expect(restored.getByRole('combobox', { name: '排序' })).toHaveCount(0)
    await viewOrder(restored)
    await restored.locator('.view-edit-shortcut').press('F2')
    await expect(restored.getByRole('checkbox', { name: '隐藏已完成' })).toBeChecked()
    await expect(restored.getByRole('combobox', { name: '排序' })).toHaveValue('deadline')
    await order([second, third, first], restored)
    await restored.getByRole('combobox', { name: '排序' }).selectOption('manual')
    await restored.getByRole('checkbox', { name: '隐藏已完成' }).uncheck()
    await order([third, second, first, fourth], restored)
    await screenshot(restored, testInfo, 'todo-manual-restored')
  }
  finally {
    await probe?.close()
    await app.close()
  }
})

test('native Todo quick edit commits one row, cancels, switches and focuses full editing', async () => {
  const testInfo = test.info()
  await seedExitNotes()
  const app = await openApp(testInfo)
  try {
    const todo = await findWindow(app.context, 'desktop-note-exit-todo')
    const view = todo.locator('.todo-editor')
    const fields = todo.getByRole('textbox', { name: '编辑待办事项' })
    const add = todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' })
    const rows = todo.locator('.todo-items > li')
    await todo.locator('.view-edit-shortcut').press('F2')
    await expect(add).toBeFocused()
    await add.fill('- 买牛奶\n  - 选无糖\n- 取快递')
    await add.press('Enter')
    await todo.getByRole('button', { name: '完成编辑' }).press('Enter')
    await todo.getByText('买牛奶', { exact: true }).click()
    await expect(fields).toHaveCount(1)
    await expect(fields).toBeFocused()
    await expect(todo.locator('.todo-controls')).toHaveCount(0)
    await fields.fill('买两瓶牛奶')
    await screenshot(todo, testInfo, 'todo-quick')
    await todo.getByText('选无糖', { exact: true }).click()
    await expect(rows.nth(1)).toContainText('买两瓶牛奶')
    await expect(fields).toBeFocused()
    await fields.fill('不应保存')
    await fields.press('Escape')
    await expect(rows.nth(2)).toContainText('选无糖')
    await todo.getByText('取快递', { exact: true }).click()
    await fields.fill('取包裹')
    await fields.press('Enter')
    await expect(fields).toHaveCount(0)
    await todo.getByText('选无糖', { exact: true }).dblclick()
    await expect(view).toHaveAttribute('data-editing', 'true')
    await expect(fields.nth(2)).toBeFocused()
    await expect(fields.nth(2)).toHaveValue('选无糖')
    await fields.nth(2).hover()
    await expect(rows.nth(2).locator('.row-actions')).toHaveCSS('opacity', '1')
    await expect(rows.first().locator('.row-actions')).toHaveCSS('opacity', '0')
    await screenshot(todo, testInfo, 'todo-focused')
    await todo.getByRole('button', { name: '完成编辑' }).press('Enter')
    await todo.getByText('买两瓶牛奶', { exact: true }).click()
    await fields.fill('买三瓶牛奶')
    await rows.nth(1).getByRole('checkbox').check()
    await expect(fields).toHaveCount(0)
    await expect(rows.nth(1)).toContainText('买三瓶牛奶')
    await invoke(app.main, 'plugin:webview|set_webview_focus', { label: 'desktop-note-exit-todo' })
    await todo.getByText('取包裹', { exact: true }).click()
    await fields.fill('取')
    await fields.hover()
    const input = await app.context.newCDPSession(todo)
    await input.send('Input.imeSetComposition', { text: 'wen', selectionStart: 3, selectionEnd: 3 })
    await todo.mouse.move(-1, 10)
    await expect(fields).toBeFocused()
    // WebView2 在输入法选词时可能只提供 229，不能把它当提交或取消。
    await fields.dispatchEvent('keydown', { key: 'Escape', isComposing: true })
    await fields.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: false })
    await expect(fields).toBeFocused()
    await input.send('Input.insertText', { text: '文' })
    await input.detach()
    await todo.keyboard.insertText('件')
    await expect(fields).toHaveValue('取文件')
    await invoke(app.main, 'plugin:webview|set_webview_focus', { label: 'main' })
    await expect(fields).toHaveCount(0)
    await expect(rows.last()).toContainText('取文件')
    await todo.getByText('选无糖', { exact: true }).click()
    await fields.fill('选低脂')
    await requestGracefulExit(app)
    const saved = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
    expect(saved.desktop_notes.find((note: { id: string }) => note.id === 'exit-todo').content)
      .toMatch(/- \[x\] 买三瓶牛奶\n +- \[ \] 选低脂\n- \[ \] 取文件$/)
  }
  finally {
    await app.close()
  }
})

test('native Todo view keeps controls out of the list and preserves nested tasks', async () => {
  const testInfo = test.info()
  await seedConfig()
  let app = await openApp(testInfo)
  try {
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    await app.main.getByRole('checkbox', { name: '启用桌面便签' }).press('Space')
    const create = app.main.getByRole('button', { name: '新建并钉选待办' })
    await expect(create).toBeEnabled()
    await create.press('Enter')
    const todo = await findWindow(app.context, 'desktop-note-')
    const label = (await getLabel(todo))!
    const view = todo.locator('.todo-editor')
    const finish = todo.getByRole('button', { name: '完成编辑' })
    const rootText = '发布演示版本'
    const childText = '检查会议投影'
    const grandchildText = '核对便签位置'
    await expect(view).toHaveAttribute('data-editing', 'false')
    await expect(todo.locator('.todo-controls')).toHaveCount(0)
    const shortcut = await todo.locator('.view-edit-shortcut').boundingBox()
    expect(shortcut?.width).toBeLessThanOrEqual(1)
    await expect(todo.getByRole('combobox', { name: '排序' })).toHaveCount(0)
    await view.dblclick({ position: { x: 20, y: 20 } })
    await expect(view).toHaveAttribute('data-editing', 'true')
    await todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' }).fill(rootText)
    await finish.press('Enter')
    const firstTask = todo.getByText(rootText, { exact: true })
    await expect(firstTask).toBeInViewport()
    await firstTask.dblclick()
    await expect(view).toHaveAttribute('data-editing', 'true')
    await expect(todo.getByRole('button', { name: '添加', exact: true })).toHaveCount(0)
    for (const [depth, title] of [childText, grandchildText].entries()) {
      const parent = todo.locator(`li[data-task-depth="${depth}"]`)
      await parent.getByRole('button', { name: '添加子任务' }).press('Enter')
      const input = todo.getByRole('textbox', { name: '新子任务，每行一条，回车添加' })
      await input.fill(title)
      await input.press('Enter')
      await expect(todo.locator(`li[data-task-depth="${depth + 1}"] input.todo-text`).first()).toHaveValue(title)
    }
    await todo.locator('li[data-task-depth="2"]').getByRole('button', { name: '优先级', exact: true }).press('Enter')
    await expect(todo.getByRole('button', { name: '高', exact: true })).toBeVisible()
    await screenshot(todo, testInfo, 'todo-priority-picker')
    await todo.getByRole('button', { name: '高', exact: true }).press('Enter')
    await todo.locator('li[data-task-depth="1"]').getByRole('button', { name: '截止日期', exact: true }).press('Enter')
    await screenshot(todo, testInfo, 'todo-deadline-picker')
    await todo.locator('input[type=date]').fill('2026-11-25')
    await screenshot(todo, testInfo, 'todo-nested-edit')
    await finish.press('Enter')
    await expect(view).toHaveAttribute('data-editing', 'false')
    await expect(todo.getByRole('combobox', { name: '排序' })).toHaveCount(0)
    await expect(todo.getByRole('checkbox', { name: '隐藏已完成' })).toHaveCount(0)
    await expect(todo.getByRole('textbox')).toHaveCount(0)
    await expect(todo.locator('li[data-task-depth="2"] .todo-text')).toHaveText(grandchildText)
    const completed = todo.locator('li[data-task-depth="2"]').getByRole('checkbox', { name: '切换完成状态' })
    await completed.check()
    await expect(completed).toBeChecked()
    await completed.dispatchEvent('dblclick', { bubbles: true })
    await expect(view).toHaveAttribute('data-editing', 'false')
    await screenshot(todo, testInfo, 'todo-nested-view')
    await todo.getByText(rootText, { exact: true }).dblclick()
    await expect(view).toHaveAttribute('data-editing', 'true')
    await expect.poll(async () => {
      const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
      return config.desktop_notes?.find((note: { content: string }) => note.content.includes(rootText))?.content
    }).toContain(`    - [x] ${grandchildText}`)
    await app.close()
    app = await openApp(testInfo)
    const restored = await findWindow(app.context, label)
    await expect(restored.locator('li[data-task-depth="1"] .todo-text')).toHaveText(childText)
    await expect(restored.locator('li[data-task-depth="2"] input[type=checkbox]')).toBeChecked()
    await expect(restored.locator('time[datetime="2026-11-25"]')).toBeVisible()
  }
  finally {
    await app.close()
  }
})

test('native Todo moves a complete branch into another task and back out', async () => {
  await seedExitNotes()
  const app = await openApp(test.info())
  try {
    const todo = await findWindow(app.context, 'desktop-note-exit-todo')
    await todo.locator('.view-edit-shortcut').press('F2')
    const add = todo.locator('.todo-editor > textarea')
    await add.fill('- 项目 A\n  - [x] 子任务\n    - 孙任务\n- 项目 B\n  - 原有子项')
    await add.press('Enter')
    const rows = todo.locator('.todo-items > li')
    const tree = () => rows.evaluateAll(list => list.map(row => [
      Number(row.getAttribute('data-task-depth')),
      row.querySelector<HTMLInputElement>('input.todo-text')?.value,
    ]))
    async function drag(from: number, to: number, ratio: number) {
      const grip = rows.nth(from).locator('.reorder')
      await grip.scrollIntoViewIfNeeded()
      const source = (await grip.boundingBox())!
      const target = (await rows.nth(to).boundingBox())!
      await todo.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
      await todo.mouse.down()
      await todo.mouse.move(target.x + target.width / 2, target.y + target.height * ratio, { steps: 10 })
      await todo.mouse.up()
    }
    await expect(rows).toHaveCount(6)
    const original = await tree()
    await drag(1, 3, 0.5)
    expect(await tree()).toEqual(original)
    await drag(1, 4, 0.5)
    await expect.poll(tree).toEqual([original[0], [0, '项目 B'], [1, '原有子项'], [1, '项目 A'], [2, '子任务'], [3, '孙任务']])
    await expect(rows.nth(4).getByRole('checkbox')).toBeChecked()
    await drag(3, 1, 0.15)
    await expect.poll(tree).toEqual(original)
  }
  finally {
    await app.close()
  }
})

test('native Todo keeps focused drafts on pointer leave and adds siblings on Enter', async () => {
  const testInfo = test.info()
  await seedExitNotes()
  const app = await openApp(testInfo)
  try {
    const todo = await findWindow(app.context, 'desktop-note-exit-todo')
    const view = todo.locator('.todo-editor')
    await todo.locator('.view-edit-shortcut').press('F2')
    await todo.getByRole('textbox', { name: '编辑待办事项' }).fill('已编辑任务')
    await todo.getByRole('button', { name: '添加子任务' }).press('Enter')
    await todo.getByRole('textbox', { name: '新子任务，每行一条，回车添加' }).fill('待保存的子任务')
    await todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' }).fill('待保存的新任务')
    await view.hover()
    await todo.locator('.note-header').hover()
    await expect(view).toHaveAttribute('data-editing', 'true')
    await todo.mouse.move(-1, 10)
    await expect(view).toHaveAttribute('data-editing', 'true')
    await expect(todo.locator('.todo-editor > textarea')).toBeFocused()
    await todo.getByRole('button', { name: '完成编辑' }).click()
    await expect(view).toHaveAttribute('data-editing', 'false')
    await expect(todo.locator('.todo-items .todo-text')).toHaveText(['已编辑任务', '待保存的子任务', '待保存的新任务'])
    await expect.poll(async () => {
      const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
      return config.desktop_notes.find((note: { id: string }) => note.id === 'exit-todo').content
    }).toBe('- [ ] 已编辑任务\n  - [ ] 待保存的子任务\n- [ ] 待保存的新任务')
    await todo.locator('.view-edit-shortcut').press('F2')
    const fields = todo.locator('input.todo-text')
    await fields.nth(1).press('Enter')
    const sibling = todo.locator('li textarea')
    await expect(sibling).toBeFocused()
    await sibling.fill('同级甲')
    await sibling.press('Enter')
    await expect(sibling).toBeFocused()
    await sibling.fill('同级乙')
    await sibling.press('Enter')
    await expect.poll(() => fields.evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))).toEqual(['已编辑任务', '待保存的子任务', '同级甲', '同级乙', '待保存的新任务'])
    await expect(todo.locator('li[data-task-depth="1"]')).toHaveCount(3)
  }
  finally {
    await app.close()
  }
})

test('native Todo aligns draft text with the target task level', async () => {
  await seedExitNotes()
  const app = await openApp(test.info())
  try {
    const todo = await findWindow(app.context, 'desktop-note-exit-todo')
    const fields = todo.locator('input.todo-text')
    const draft = todo.locator('li textarea')
    // 比较文字起点，包含边框和内边距，避免只对齐输入框外沿。
    const textStart = (field: Locator) => field.evaluate((element) => {
      const style = getComputedStyle(element)
      return element.getBoundingClientRect().left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft)
    })

    await todo.locator('.view-edit-shortcut').press('F2')
    await fields.first().fill('其它')
    await addTodo(todo, '运营推广')
    await todo.locator('[data-add-child="0"]').press('Enter')
    await draft.fill('依赖库联网\n岗位价值')
    const childStart = await textStart(draft)
    await draft.press('Enter')
    await expect(fields.nth(2)).toHaveValue('岗位价值')
    await fields.nth(2).press('Enter')
    await draft.fill('电力交易评估')
    await screenshot(todo, test.info(), 'todo-sibling-draft')
    const siblingStart = await textStart(fields.nth(2))
    expect.soft(await textStart(draft)).toBeCloseTo(siblingStart, 0)
    expect.soft(childStart).toBeCloseTo(siblingStart, 0)
    expect.soft(await textStart(todo.locator('.todo-editor > textarea'))).toBeCloseTo(await textStart(fields.first()), 0)
    await draft.press('Enter')
    await expect(fields.nth(3)).toHaveValue('电力交易评估')
    expect.soft(await textStart(fields.nth(3))).toBeCloseTo(siblingStart, 0)
    expect.soft(await textStart(draft)).toBeCloseTo(siblingStart, 0)

    await todo.getByRole('combobox', { name: '排序' }).selectOption('priority')
    await todo.locator('[data-add-child="2"]').press('Enter')
    await draft.fill('核对指标')
    const grandchildStart = await textStart(draft)
    await draft.press('Enter')
    await expect(fields.nth(3)).toHaveValue('核对指标')
    expect.soft(grandchildStart).toBeCloseTo(await textStart(fields.nth(3)), 0)
    await fields.nth(3).press('Enter')
    expect(await textStart(draft)).toBeCloseTo(await textStart(fields.nth(3)), 0)
  }
  finally {
    await app.close()
  }
})

test('native Todo saves unfinished drafts when the note window loses focus', async () => {
  await seedExitNotes()
  const app = await openApp(test.info())
  try {
    const label = 'desktop-note-exit-todo'
    const todo = await findWindow(app.context, label)
    const view = todo.locator('.todo-editor')
    const draft = todo.locator('.todo-editor > textarea')
    await expect(view).toBeVisible()
    await invoke(app.main, 'plugin:webview|set_webview_focus', { label })
    await todo.locator('.view-edit-shortcut').press('F2')
    await todo.getByRole('button', { name: '添加子任务' }).press('Enter')
    await todo.locator('li textarea').fill('子任务草稿')
    await draft.fill('移出鼠标')
    await draft.hover()
    await todo.mouse.move(-1, 10)
    await expect(draft).toBeFocused()
    await todo.keyboard.insertText('后继续输入')
    await expect(draft).toHaveValue('移出鼠标后继续输入')

    // 切换原生窗口，不按回车或“完成编辑”，也不靠关闭窗口触发保存。
    await invoke(app.main, 'plugin:webview|set_webview_focus', { label: 'main' })
    await expect(view).toHaveAttribute('data-editing', 'false')
    await expect(todo.locator('.todo-items .todo-text')).toHaveText(['退出前任务', '子任务草稿', '移出鼠标后继续输入'])
    await expect.poll(async () => {
      try {
        const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
        return config.desktop_notes.find((note: { id: string }) => note.id === 'exit-todo').content
      }
      catch (error) {
        // 原生存储正在写入时可能读到不完整的 JSON，等下一次轮询再校验。
        if (error instanceof SyntaxError)
          return null
        throw error
      }
    }).toBe('- [ ] 退出前任务\n  - [ ] 子任务草稿\n- [ ] 移出鼠标后继续输入')
  }
  finally {
    await app.close()
  }
})

test('native Todo keeps each child draft with its parent when switching rows or filters', async () => {
  await seedExitNotes()
  const app = await openApp(test.info())
  try {
    const todo = await findWindow(app.context, 'desktop-note-exit-todo')
    await todo.locator('.view-edit-shortcut').press('F2')
    const rootInput = todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' })
    await rootInput.fill('第二个父任务')
    await rootInput.press('Enter')
    const parents = todo.locator('li[data-task-depth="0"]')
    const childInput = todo.getByRole('textbox', { name: '新子任务，每行一条，回车添加' })
    await parents.first().getByRole('button', { name: '添加子任务' }).press('Enter')
    await childInput.fill('第一个子任务')
    await parents.nth(1).getByRole('button', { name: '添加子任务' }).press('Enter')
    await childInput.fill('第二个子任务')
    await todo.getByRole('checkbox', { name: '隐藏已完成' }).press('Space')
    await todo.getByRole('button', { name: '完成编辑' }).press('Enter')
    await expect(todo.locator('li[data-task-depth="1"] .todo-text')).toHaveText(['第一个子任务', '第二个子任务'])
    await expect(todo.locator('li[data-task-depth="0"]').nth(1).locator('+ li .todo-text')).toHaveText('第二个子任务')
  }
  finally {
    await app.close()
  }
})

test('native Todo adds multiline drafts and nested Markdown tasks in batches', async () => {
  const testInfo = test.info()
  await seedConfig()
  let app = await openApp(testInfo)
  try {
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    await app.main.getByRole('checkbox', { name: '启用桌面便签' }).press('Space')
    const create = app.main.getByRole('button', { name: '新建并钉选待办' })
    await expect(create).toBeEnabled()
    await create.press('Enter')
    const todo = await findWindow(app.context, 'desktop-note-')
    const label = (await getLabel(todo))!
    await todo.locator('.view-edit-shortcut').press('F2')

    const root = todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' })
    const rows = todo.locator('.todo-items > li')
    await root.fill('收集反馈')
    await root.press('Shift+Enter')
    await todo.keyboard.insertText('整理议程')
    await expect(root).toHaveValue('收集反馈\n整理议程')
    await expect(rows).toHaveCount(0)
    await root.press('Enter')
    await expect(rows).toHaveCount(2)
    await expect(root).toHaveValue('')

    const markdown = [
      '1. 准备发布',
      '   - [x] 验证升级',
      '',
      '     + 记录测试结果',
      '2) 通知团队',
    ].join('\n')
    await root.focus()
    await todo.keyboard.insertText(markdown)
    await expect(root).toHaveValue(markdown)
    await expect(rows).toHaveCount(2)
    await root.scrollIntoViewIfNeeded()
    await root.evaluate(element => element.scrollTo({ top: 0 }))
    await screenshot(todo, testInfo, 'todo-bulk-markdown-draft')
    await root.press('Enter')
    await expect(rows).toHaveCount(6)

    const parent = rows.filter({ has: todo.getByTitle('准备发布', { exact: true }) })
    await parent.getByRole('button', { name: '添加子任务' }).press('Enter')
    const child = todo.getByRole('textbox', { name: '新子任务，每行一条，回车添加' })
    await expect(child).toBeFocused()
    await todo.keyboard.insertText('- 准备公告\n  * [ ] 核对链接\n- 确认发送时间')
    await child.press('Enter')
    await expect(child).toHaveValue('')
    await expect(rows).toHaveCount(9)
    await todo.getByRole('button', { name: '完成编辑' }).click()

    const expected = [
      ['收集反馈', '0', false],
      ['整理议程', '0', false],
      ['准备发布', '0', false],
      ['验证升级', '1', true],
      ['记录测试结果', '2', false],
      ['准备公告', '1', false],
      ['核对链接', '2', false],
      ['确认发送时间', '1', false],
      ['通知团队', '0', false],
    ]
    const checkTasks = (page: Page) => expect.poll(() => page.locator('.todo-items > li').evaluateAll(items => items.map(row => [
      row.querySelector('.todo-text')?.textContent,
      row.getAttribute('data-task-depth'),
      row.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked,
    ]))).toEqual(expected)
    await checkTasks(todo)
    await todo.locator('.todo-editor').evaluate(element => element.scrollTo({ top: 0 }))
    await screenshot(todo, testInfo, 'todo-bulk-nested-tasks')

    const noteId = noteIdFromUrl(todo)
    await expect.poll(async () => {
      const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
      return config.desktop_notes?.find((note: { id: string }) => note.id === noteId)?.content
    }).toContain('  - [ ] 准备公告\n    - [ ] 核对链接\n  - [ ] 确认发送时间')
    await app.close()
    app = await openApp(testInfo)
    await checkTasks(await findWindow(app.context, label))
  }
  finally {
    await app.close()
  }
})

test('native Todo preserves the pasted package tree and sizes the draft to its content', async () => {
  const testInfo = test.info()
  await seedConfig()
  const app = await openApp(testInfo)
  try {
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    await app.main.getByRole('checkbox', { name: '启用桌面便签' }).press('Space')
    const create = app.main.getByRole('button', { name: '新建并钉选待办' })
    await expect(create).toBeEnabled()
    await create.press('Enter')
    const todo = await findWindow(app.context, 'desktop-note-')
    await todo.locator('.view-edit-shortcut').press('F2')

    const draft = todo.getByRole('textbox', { name: '新待办事项，每行一条，回车添加' })
    const height = () => draft.evaluate(element => element.clientHeight)
    const emptyHeight = await height()
    await draft.fill('这是一条会在输入框里自动折行的新任务。'.repeat(8))
    await expect.poll(height).toBeGreaterThan(emptyHeight)
    await draft.clear()
    await expect.poll(height).toBe(emptyHeight)

    const packages = 'core crypto cache storage capacitor data_pipe reach scheduler vecdb reldb audit payment ui api-client api-contract kit serv iam deploy ai runner cli'.split(' ')
    const apps = 'corporate-website h5-app api-service api-service-contract h5-app mobile-app ai-playground agent desktop-app admin-console framework-website'.split(' ')
    const markdown = [
      '- packages',
      ...packages.map(name => `  - ${name}`),
      ' - feedback',
      '- apps',
      ...apps.map(name => `  - ${name}`),
      '- docs',
      '- page',
      '- ci流程',
      '',
    ].join('\n')
    await draft.focus()
    await todo.keyboard.insertText(markdown)
    await expect(draft).toHaveValue(markdown)
    await expect.poll(height).toBeGreaterThan(emptyHeight)
    expect(await draft.evaluate(element => element.scrollHeight)).toBeGreaterThan(await height())
    await draft.scrollIntoViewIfNeeded()
    await draft.evaluate(element => element.scrollTo({ top: 0 }))
    await screenshot(todo, testInfo, 'todo-package-tree-draft')
    await draft.press('Enter')
    await expect(draft).toHaveValue('')
    await expect.poll(height).toBe(emptyHeight)
    await todo.getByRole('button', { name: '完成编辑' }).click()

    const rows = todo.locator('.todo-items > li')
    await expect(rows).toHaveCount(39)
    await expect(rows.locator('.todo-text')).toHaveText(['packages', ...packages, 'feedback', 'apps', ...apps, 'docs', 'page', 'ci流程'])
    await expect(rows.filter({ has: todo.getByText('feedback', { exact: true }) })).toHaveAttribute('data-task-depth', '1')
    await expect(todo.locator('li[data-task-depth="0"] .todo-text')).toHaveText(['packages', 'apps', 'docs', 'page', 'ci流程'])
    await todo.locator('.todo-editor').evaluate(element => element.scrollTo({ top: 0 }))
    await screenshot(todo, testInfo, 'todo-package-tree')
  }
  finally {
    await app.close()
  }
})

test('native Show Desktop keeps open notes visible without covering other apps', async () => {
  await requireInputDesktop()
  const testInfo = test.info()
  await seedConfig()
  const app = await openApp(testInfo)
  const pid = app.processHandle.pid!
  let probe: Awaited<ReturnType<typeof openDesktopProbe>> | undefined
  let desktopShown = false
  try {
    probe = await openDesktopProbe(pid)
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    const enabled = app.main.getByRole('checkbox', { name: '启用桌面便签' })
    await enabled.press('Space')
    const createTodo = app.main.getByRole('button', { name: '新建并钉选待办' })
    await expect(createTodo).toBeEnabled()
    await createTodo.press('Enter')
    const note = await findWindow(app.context, 'desktop-note-')
    await addTodo(note, '显示桌面时查看待办')
    await expect(note.getByRole('textbox', { name: '编辑待办事项' })).toHaveValue('显示桌面时查看待办')

    await invoke(app.main, 'show_window')
    const original = await probe.inspect()
    expect(original.main).toMatchObject({ visible: true, iconic: false })
    expect(original.note.topmost).toBe(false)
    for (const cycle of [1, 2]) {
      await invoke(app.main, 'show_window')
      await probe.inspect('FocusMain')
      await expect.poll(async () => {
        const state = await probe!.inspect()
        return state.foregroundHwnd === state.main.hwnd && !state.main.iconic
      }, { message: `Before Win+D cycle ${cycle}, the isolated main window must own focus` }).toBe(true)
      desktopShown = true
      let shown = await probe.inspect('WinD')
      try {
        await expect.poll(async () => {
          shown = await probe!.inspect()
          // Win+D foreground and minimization WinEvents arrive separately.
          // Wait for the whole expected desktop layer before checking its snapshot.
          return /^(?:Progman|WorkerW)$/.test(shown.foregroundClassName)
            && shown.note.centerHitsWindow && shown.note.topmost && shown.main.iconic
        }, { message: `Win+D cycle ${cycle}` }).toBe(true)
      }
      catch (error) {
        await testInfo.attach('win-d-last-state', { body: JSON.stringify(shown), contentType: 'application/json' })
        throw new Error(`Win+D cycle ${cycle} did not show the note: ${JSON.stringify(shown)}`, { cause: error })
      }
      await testInfo.attach(`win-d-shown-${cycle}`, { body: JSON.stringify(shown), contentType: 'application/json' })
      expect(shown.foregroundClassName).toMatch(/^(?:Progman|WorkerW)$/)
      expect(shown.main.iconic).toBe(true)
      expect(shown.note).toMatchObject({
        visible: true,
        iconic: false,
        cloakFlags: 0,
        centerHitsWindow: true,
        topmost: true,
      })
      if (cycle === 1) {
        const completed = note.getByRole('checkbox', { name: '切换完成状态' })
        await completed.dispatchEvent('click')
        await expect(completed).toBeChecked()
        const path = testInfo.outputPath('win-d-note.png')
        await probe.inspect('Inspect', path)
        await testInfo.attach('win-d-note', { path, contentType: 'image/png' })
      }
      let restored = await probe.inspect('WinD')
      await expect.poll(async () => {
        restored = await probe!.inspect()
        return !restored.main.iconic && !restored.note.topmost
      }, { message: `After Win+D: ${JSON.stringify(restored)}` }).toBe(true)
      await testInfo.attach(`win-d-restored-${cycle}`, { body: JSON.stringify(restored), contentType: 'application/json' })
      expect(restored.foregroundClassName).not.toMatch(/^(?:Progman|WorkerW)$/)
      desktopShown = false
      expect(restored.main.iconic).toBe(false)
      expect(restored.note.topmost, JSON.stringify(restored)).toBe(false)
    }
  }
  finally {
    if (desktopShown && probe) {
      const current = await probe.inspect().catch(() => null)
      if (current && (current.note.topmost || /^(?:Progman|WorkerW)$/.test(current.foregroundClassName))) {
        await probe.inspect('WinD').catch(() => {})
      }
    }
    await probe?.close()
    await app.close()
  }
})

interface DisplayArea {
  x: number
  y: number
  width: number
  height: number
}

interface PhysicalDisplay {
  deviceName: string
  primary: boolean
  workArea: DisplayArea
  dpi: { x: number, y: number }
  targetNames: string[]
  targetIds: string[]
}

interface DisplayTopology {
  mode: string
  activeRdp: boolean
  monitors: PhysicalDisplay[]
}

async function displayTopology(): Promise<DisplayTopology> {
  const { stdout } = await runCommand('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fileURLToPath(new URL('./display-topology.ps1', import.meta.url)),
  ], { windowsHide: true })
  return JSON.parse(stdout)
}

test('native RDP note geometry preserves the local monitor profile', async () => {
  await requireInputDesktop()
  const topology = await displayTopology()
  test.skip(!topology.activeRdp, 'Requires an active Windows RDP session')

  const display = topology.monitors.find(display => display.primary)
  expect(display).toBeDefined()
  const area = display!.workArea
  const remoteMonitor = `windows:rdp:${display!.deviceName.toLowerCase()}`
  const localMonitor = 'windows:e2e-local-panel'
  const localGeometry = { x: 154, y: 165, width: 320, height: 280 }
  const localProfiles: Record<string, typeof localGeometry> = { [localMonitor]: localGeometry }
  const localBounds = {
    ...localGeometry,
    monitor: localMonitor,
    preferredMonitor: localMonitor,
    monitorBounds: localProfiles,
  }
  const noteId = 'rdp-geometry'
  const label = `desktop-note-${noteId}`
  const content = '远程桌面便签位置'
  await seedExitNotes()
  const path = resolve(dataDirectory!, 'config.json')
  const readConfig = async () => JSON.parse(await readFile(path, 'utf8'))
  const config = await readConfig()
  const boundsKey = `note_bounds_${noteId}`
  config.desktop_notes = [{ ...config.desktop_notes[0], id: noteId, content: `# ${content}` }]
  config[boundsKey] = localBounds
  await writeFile(path, JSON.stringify(config))
  const readSavedBounds = async () => (await readConfig())[boundsKey] as typeof localBounds

  const testInfo = test.info()
  let app = await openApp(testInfo)
  try {
    let note = await findWindow(app.context, label)
    await expect(note.getByRole('heading', { name: content })).toBeVisible()
    await expect.poll(() => isVisible(note)).toBe(true)
    expect(await readSavedBounds()).toEqual(localBounds)

    const geometry = () => invoke<{ x: number, y: number }>(note, 'plugin:window|outer_position', { label })
    const size = await invoke<{ width: number, height: number }>(note, 'plugin:window|inner_size', { label })
    const scale = await invoke<number>(note, 'plugin:window|scale_factor', { label })
    const horizontalRoom = area.width - size.width
    expect(horizontalRoom, 'The remote work area must fit two distinct window positions').toBeGreaterThanOrEqual(40)
    const initial = await geometry()
    const left = area.x + Math.floor(horizontalRoom / 4)
    const right = area.x + Math.floor(horizontalRoom * 3 / 4)
    const position = {
      x: Math.abs(initial.x - left) > Math.abs(initial.x - right) ? left : right,
      y: area.y + Math.floor(Math.max(0, area.height - size.height) / 3),
    }
    const move = (position: { x: number, y: number }) => invoke(note, 'plugin:window|set_position', {
      label,
      value: { Physical: position },
    })
    await expect.poll(async () => {
      const saved = await readSavedBounds().catch(() => null)
      const remote = saved?.monitorBounds[remoteMonitor]
      if (remote && saved?.monitor === remoteMonitor) {
        return {
          x: area.x + Math.round(remote.x * scale),
          y: area.y + Math.round(remote.y * scale),
        }
      }
      // 等待拓扑稳定时重发不同的坐标，确保每次都有原生移动事件。
      await move({ x: position.x - 8, y: position.y })
      await move(position)
      return null
    }, { intervals: [500, 900, 1_200] }).toEqual(position)
    await expect.poll(geometry).toEqual(position)
    const saved = await readSavedBounds()
    expect(saved.preferredMonitor).toBe(localMonitor)
    expect(saved.monitorBounds[localMonitor]).toEqual(localGeometry)

    await requestGracefulExit(app)
    await app.close()
    app = await openApp(testInfo)
    note = await findWindow(app.context, label)
    await expect(note.getByRole('heading', { name: content })).toBeVisible()
    await expect.poll(geometry).toEqual(position)
    expect(await readSavedBounds()).toEqual(saved)
  }
  finally {
    await app.close()
  }
})

test('manual Windows topology and virtual desktop acceptance', async () => {
  const mode = process.env.AI_ASK_E2E_MANUAL_DESKTOP
  test.skip(mode !== '1' && mode !== 'virtual' && mode !== 'projection', 'Requires someone at the Windows desktop to switch displays and virtual desktops')
  test.setTimeout(15 * 60_000)
  await requireInputDesktop()
  const testInfo = test.info()
  const evidence: Record<string, unknown> = {}
  const virtualOnly = mode === 'virtual'
  async function checkpoint(name: string, instructions: string) {
    await writeFile(testInfo.outputPath('next-step.json'), JSON.stringify({ name, instructions }, null, 2))
  }
  function withinWindowArea(state: NativeWindowState, area: DisplayArea) {
    const { left, top, right, bottom } = state.rect
    return left >= area.x - 8 && top >= area.y - 8
      && right <= area.x + area.width + 8 && bottom <= area.y + area.height + 8
  }
  function frameMatches(current: NativeRect, original: NativeRect, tolerance = 0) {
    return Math.abs(current.left - original.left) <= tolerance
      && Math.abs(current.top - original.top) <= tolerance
      && Math.abs(current.right - original.right) <= tolerance
      && Math.abs(current.bottom - original.bottom) <= tolerance
  }
  await seedConfig()
  let app = await openApp(testInfo)
  let probe: Awaited<ReturnType<typeof openDesktopProbe>> | undefined
  try {
    probe = await openDesktopProbe(app.processHandle.pid!)
    const original = await displayTopology()
    const target = original.monitors.find(display => !display.primary) ?? (virtualOnly ? original.monitors[0] : undefined)
    expect(target, virtualOnly ? 'Start with a connected display' : 'Start with two physically connected displays in Extend mode').toBeDefined()
    if (!virtualOnly) {
      expect(original.mode).toBe('extend')
    }
    const { workArea } = target!
    await openSettings(app.main)
    await app.main.getByRole('button', { name: /桌面便签/ }).press('Enter')
    const enabled = app.main.getByRole('checkbox', { name: '启用桌面便签' })
    await enabled.press('Space')
    await expect(enabled).toBeChecked()
    const createTodo = app.main.getByRole('button', { name: '新建并钉选待办' })
    await expect(createTodo).toBeEnabled()
    await createTodo.press('Enter')
    let note = await findWindow(app.context, 'desktop-note-')
    const label = (await getLabel(note))!
    await addTodo(note, '实机验收：显示桌面后勾选这项')
    const completed = note.getByRole('checkbox', { name: '切换完成状态' })
    const position = { x: workArea.x + 163, y: workArea.y + 125 }
    const noteId = noteIdFromUrl(note)
    const readSavedBounds = async () => {
      const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
      return config[`note_bounds_${noteId}`] as {
        monitor?: string
        preferredMonitor?: string
        monitorBounds?: Record<string, { x: number, y: number }>
      } | undefined
    }
    const outerPosition = () => invoke<{ x: number, y: number }>(note, 'plugin:window|outer_position', { label })
    const move = async (x: number, y: number) => {
      const labelPayload = { label }
      await invoke(note, 'plugin:window|set_position', { ...labelPayload, value: { Physical: { x: x + 13, y: y + 11 } } })
      await expect.poll(outerPosition).toEqual({ x: x + 13, y: y + 11 })
      await invoke(note, 'plugin:window|set_position', { ...labelPayload, value: { Physical: { x, y } } })
    }
    const device = (display: PhysicalDisplay) => `windows:${display.targetIds[0].toLowerCase()}`
    await expect.poll(async () => {
      await move(position.x, position.y)
      return (await readSavedBounds())?.monitor?.toLowerCase()
    }, { intervals: [350, 650, 1000] }).toBe(device(target!))
    await expect.poll(async () => {
      const state = (await probe!.inspect()).note
      return state.visible && !state.iconic && !state.cloakFlags && withinWindowArea(state, workArea)
    }).toBe(true)
    await expect.poll(async () => (await readSavedBounds())?.monitor?.toLowerCase()).toBe(device(target!))
    await expect.poll(outerPosition).toEqual(position)
    const originalOuter = await outerPosition()
    const baseline = (await probe.inspect()).note
    const saved = await readSavedBounds()
    evidence.baseline = { topology: original, note: baseline, saved }

    const manualWait = { timeout: 180_000, intervals: [250, 500, 1000] }
    if (mode !== 'projection') {
      await checkpoint('switch-away', '切换到另一 Windows 虚拟桌面（Win+Ctrl+→ 或 Win+Ctrl+D），等提示再切回。')
      await expect.poll(async () => (await probe!.inspect()).main.cloakFlags, manualWait).toBeGreaterThan(0)
      let away = await probe.inspect()
      await expect.poll(async () => {
        away = await probe!.inspect()
        return away.main.cloakFlags > 0 && away.note.visible && !away.note.iconic
          && !away.note.cloakFlags && away.note.centerHitsWindow && frameMatches(away.note.rect, baseline.rect)
      }).toBe(true)
      const virtualPath = testInfo.outputPath('virtual-desktop-note.png')
      evidence.virtualDesktopAway = await probe.inspect('Inspect', virtualPath)
      await testInfo.attach('virtual-desktop-note', { path: virtualPath, contentType: 'image/png' })
      await checkpoint('switch-back', '回到原虚拟桌面（Win+Ctrl+←），先不要切换投影。')
      await expect.poll(async () => {
        const state = await probe!.inspect()
        return state.main.cloakFlags === 0 && state.note.visible && !state.note.cloakFlags
          && !state.note.iconic && frameMatches(state.note.rect, baseline.rect)
      }, manualWait).toBe(true)
      evidence.virtualDesktopBack = await probe.inspect()
    }
    if (virtualOnly) {
      await checkpoint('complete', '已记录虚拟桌面切换和原位置恢复。')
      return
    }

    await checkpoint('primary-only', '按 Win+P，选「仅电脑屏幕」，保持此模式。')
    let single: DisplayTopology | undefined
    await expect.poll(async () => {
      single = await displayTopology()
      return single.monitors.length === 1 && single.mode === 'internal'
    }, { ...manualWait, intervals: [1200, 1600] }).toBe(true)
    await expect.poll(async () => {
      const state = (await probe!.inspect()).note
      return state.visible && !state.iconic && !state.cloakFlags && withinWindowArea(state, single!.monitors[0].workArea)
    }).toBe(true)
    evidence.primaryOnly = { topology: single, desktop: await probe.inspect(), saved: await readSavedBounds() }
    expect(await readSavedBounds()).toEqual(saved)

    const primary = single!.monitors[0]
    const primaryPosition = { x: primary.workArea.x + 373, y: primary.workArea.y + 285 }
    const primaryMonitor = device(primary)
    const externalMonitor = device(target!)
    await expect.poll(async () => {
      await move(primaryPosition.x, primaryPosition.y)
      return (await readSavedBounds())?.monitor?.toLowerCase()
    }, { intervals: [350, 650, 1000] }).toBe(primaryMonitor)
    await expect.poll(outerPosition).toEqual(primaryPosition)
    const edited = await readSavedBounds()
    expect(edited?.preferredMonitor?.toLowerCase()).toBe(externalMonitor)
    expect(Object.keys(edited?.monitorBounds ?? {}).map(key => key.toLowerCase())).toEqual(expect.arrayContaining([primaryMonitor, externalMonitor]))
    evidence.primaryEdited = { topology: single, desktop: await probe.inspect(), saved: edited }

    await checkpoint('edit-win-d', '在单屏模式按 Win+D，看到便签后，用鼠标勾选「实机验收：显示桌面后勾选这项」，先停在桌面。')
    await expect.poll(async () => {
      const state = await probe!.inspect()
      return state.note.topmost && state.note.centerHitsWindow && !state.note.iconic && !state.note.cloakFlags
    }, manualWait).toBe(true)
    await expect(completed).toBeChecked({ timeout: manualWait.timeout })
    const screenshotPath = testInfo.outputPath('win-d-after-projecting.png')
    evidence.winD = await probe.inspect('Inspect', screenshotPath)
    await testInfo.attach('win-d-after-projecting', { path: screenshotPath, contentType: 'image/png' })

    await checkpoint('extend-again', '再按 Win+D 恢复应用，然后 Win+P 选「扩展」。')
    let extended: DisplayTopology | undefined
    await expect.poll(async () => {
      extended = await displayTopology()
      return extended.mode === 'extend' && extended.monitors.length === original.monitors.length
    }, { ...manualWait, intervals: [1200, 1600] }).toBe(true)
    await expect.poll(async () => {
      const state = (await probe!.inspect()).note
      // Whole logical pixels round at the monitor's DPI; compare at most one logical pixel per edge.
      const tolerance = Math.ceil(Math.max(target!.dpi.x, target!.dpi.y) / 96)
      return state.visible && !state.topmost && !state.iconic && !state.cloakFlags
        && frameMatches(state.rect, baseline.rect, tolerance)
    }).toBe(true)
    evidence.extendRestored = { topology: extended, desktop: await probe.inspect(), saved: await readSavedBounds() }
    expect(await readSavedBounds()).toEqual(edited)
    await expect.poll(outerPosition).toEqual(originalOuter)
    await expect(completed).toBeChecked()

    await checkpoint('primary-again', '请再次按 Win+P 选择「仅电脑屏幕」，验证调整后的内屏位置仍在。')
    await expect.poll(async () => (await displayTopology()).mode, manualWait).toBe('internal')
    await expect.poll(outerPosition).toEqual(primaryPosition)
    expect(await readSavedBounds()).toEqual(edited)
    evidence.primaryRestored = { topology: await displayTopology(), desktop: await probe.inspect(), saved: edited }

    await probe.close()
    probe = undefined
    await app.close()
    app = await openApp(testInfo)
    probe = await openDesktopProbe(app.processHandle.pid!)
    note = await findWindow(app.context, label)
    await expect.poll(outerPosition).toEqual(primaryPosition)
    await expect(note.getByRole('checkbox', { name: '切换完成状态' })).toBeChecked()
    evidence.primaryAfterRestart = { desktop: await probe.inspect(), saved: await readSavedBounds() }

    await checkpoint('restore-extension', '请按 Win+P 恢复「扩展」。')
    await expect.poll(async () => (await displayTopology()).mode, manualWait).toBe('extend')
    await expect.poll(outerPosition).toEqual(originalOuter)
    expect(await readSavedBounds()).toEqual(edited)
    await checkpoint('complete', '扩展模式已恢复，内屏和外屏的独立位置均已核对。')
  }
  finally {
    await testInfo.attach('physical-display-and-virtual-desktop', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' })
    await probe?.close()
    await app.close()
  }
})

test('manual Windows resume display acceptance after restart', async () => {
  test.skip(process.env.AI_ASK_E2E_MANUAL_DESKTOP !== 'resume', 'Requires the saved two-display test profile')
  test.setTimeout(6 * 60_000)
  await requireInputDesktop()
  const testInfo = test.info()
  const app = await openApp(testInfo)
  try {
    const note = await findWindow(app.context, 'desktop-note-')
    const label = (await getLabel(note))!
    const noteId = noteIdFromUrl(note)
    const config = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
    const saved = config[`note_bounds_${noteId}`]
    const original = await displayTopology()
    const verify = async (display: PhysicalDisplay, id: string) => {
      const geometry = saved.monitorBounds[id]
      const expected = {
        x: display.workArea.x + Math.round(geometry.x * display.dpi.x / 96),
        y: display.workArea.y + Math.round(geometry.y * display.dpi.y / 96),
      }
      await expect.poll(() => invoke(note, 'plugin:window|outer_position', { label })).toEqual(expected)
      await expect(note.getByRole('checkbox', { name: '切换完成状态' })).toBeChecked()
    }
    if (original.mode === 'internal') {
      await verify(original.monitors[0], saved.monitor)
    }
    await writeFile(testInfo.outputPath('next-step.json'), JSON.stringify({ name: 'restore-extension' }))
    let external: PhysicalDisplay | undefined
    await expect.poll(async () => {
      const current = await displayTopology()
      external = current.monitors.find(display => display.targetIds.some(id => `windows:${id.toLowerCase()}` === saved.preferredMonitor))
      return current.mode === 'extend' && Boolean(external)
    }, { timeout: 4 * 60_000, intervals: [1200, 1600] }).toBe(true)
    await verify(external!, saved.preferredMonitor)
    await screenshot(note, testInfo, 'external-position-after-restart')
  }
  finally {
    await app.close()
  }
})

test('native Hai Markdown requires image opt-in and signed updates show an explicit fallback', async () => {
  const testInfo = test.info()
  let imageRequests = 0
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGmcAAAAASUVORK5CYII=', 'base64')
  const imageServer = createHttpServer((_, response) => {
    imageRequests++
    response.writeHead(200, { 'Content-Type': 'image/png' })
    response.end(png)
  }).listen(0, '127.0.0.1')
  await once(imageServer, 'listening')
  const address = imageServer.address()
  if (!address || typeof address === 'string')
    throw new Error('Could not start the isolated image fixture')
  const imageUrl = `http://127.0.0.1:${address.port}/private-note.png`
  let app: Awaited<ReturnType<typeof openApp>> | undefined
  try {
    await seedExitNotes()
    const path = resolve(dataDirectory!, 'config.json')
    const config = JSON.parse(await readFile(path, 'utf8'))
    config.desktop_notes.find((note: { id: string }) => note.id === 'exit-markdown').content = `# 外图隐私验收\n\n![手动加载测试](${imageUrl})`
    await writeFile(path, JSON.stringify(config))
    app = await openApp(testInfo)
    const note = await findWindow(app.context, 'desktop-note-exit-markdown')
    const show = note.getByRole('button', { name: '显示外部图片', exact: true })
    await expect(show).toBeVisible()
    expect(imageRequests).toBe(0)
    await expect(note.locator('.note-preview img')).toHaveCount(0)
    await show.press('Enter')
    await expect.poll(() => imageRequests).toBe(1)
    await expect.poll(() => note.locator('.note-preview img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1)
    await screenshot(note, testInfo, 'private-markdown-image-opt-in')
    await note.getByRole('button', { name: '隐藏外部图片', exact: true }).press('Enter')
    await expect(note.locator('.note-preview img')).toHaveCount(0)
    await note.reload()
    await expect(show).toBeVisible()
    expect(imageRequests).toBe(1)
    await openSettings(app.main)
    await app.main.getByRole('navigation', { name: '设置' }).getByRole('button', { name: /关于/ }).press('Enter')
    const updater = app.main.getByTestId('desktop-update-status')
    await expect(updater).toHaveAttribute('data-status', 'unavailable')
    await expect(updater).toContainText('发布页下载')
    await expect(updater.getByRole('button')).toHaveCount(1)
    await screenshot(app.main, testInfo, 'signed-updater-unconfigured-fallback')
  }
  finally {
    await app?.close()
    await new Promise<void>((resolveClose, reject) => imageServer.close(error => error ? reject(error) : resolveClose()))
  }
})

test('native update confirmation aligns the close button and actions and preserves the download on cancel', async () => {
  const testInfo = test.info()
  await seedConfig()
  const app = await openApp(testInfo)
  try {
    const page = app.main
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openSettings(page)
    await page.getByRole('navigation', { name: '设置' }).getByRole('button', { name: /关于/ }).press('Enter')
    const status = page.locator('.settings-main').getByTestId('desktop-update-status')
    await expect(status).toHaveAttribute('data-status', 'unavailable')
    // 调试版关闭了更新源，只模拟下载就绪，不触发真实安装。
    await page.evaluate(async (modulePath) => {
      const { desktopUpdate } = await import(modulePath)
      desktopUpdate.status = 'ready'
    }, '/src/lib/utils/desktop-update.svelte.ts')
    const trigger = status.getByRole('button', { name: '安装并重启' })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '安装更新并重启' })
    await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    const [panel, title, close, message, cancel, confirm] = await Promise.all([
      dialog,
      dialog.getByRole('heading'),
      dialog.getByRole('button').first(),
      dialog.getByText('保存失败将取消安装。'),
      dialog.getByRole('button', { name: '取消' }),
      dialog.getByTestId('desktop-update-confirm'),
    ].map(locator => locator.evaluate(el => el.getBoundingClientRect().toJSON())))
    expect(close.left).toBeGreaterThan(title.right)
    expect(Math.abs(close.y + close.height / 2 - title.y - title.height / 2)).toBeLessThan(2)
    expect(message.top).toBeGreaterThan(title.bottom)
    expect(cancel.top).toBeGreaterThan(message.bottom)
    expect(cancel.right).toBeLessThan(confirm.left)
    expect(Math.abs(cancel.top - confirm.top)).toBeLessThan(2)
    expect(Math.abs(panel.right - confirm.right - (title.left - panel.left))).toBeLessThan(2)
    await screenshot(page, testInfo, 'update-confirmation')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await trigger.click()
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(dialog).toBeHidden()
    await expect(status).toHaveAttribute('data-status', 'ready')
  }
  finally {
    await app.close()
  }
})

test('native quick notes save on hide, restore tabs, pin only on request and flush on exit', async () => {
  await seedConfig()
  let app = await openApp(test.info())
  // Store 写回配置时短暂截断文件，轮询只使用完整的落盘快照。
  const stored = async () => {
    let notes: { id: string, visible: boolean }[] = []
    await expect(async () => {
      const data = JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8'))
      expect(Array.isArray(data.desktop_notes)).toBe(true)
      notes = data.desktop_notes
    }).toPass({ timeout: 2_000, intervals: [50, 100] })
    return notes
  }
  try {
    await expect.poll(() => invoke(app.main, 'get_global_shortcut_statuses')).toContainEqual(
      expect.objectContaining({ kind: 'quickNotesHotkey', accelerator: 'Control+Alt+Shift+F7', failure: null }),
    )
    await app.main.getByRole('button', { name: '快速记', exact: true }).press('Enter')
    const quick = await findWindow(app.context, 'quick-notes')
    const editor = quick.locator('.quick-editor [role=document][contenteditable=true]')
    await expect(editor).toBeFocused()
    const documentPanel = quick.locator('.quick-document')
    await expect(documentPanel).toHaveCSS('border-radius', '0px')
    await expect(documentPanel).toHaveCSS('border-width', '0px')
    await expect(documentPanel).toHaveCSS('box-shadow', 'none')
    expect((await quick.locator('.top').boundingBox())!.height).toBeLessThanOrEqual(42)
    const find = quick.getByRole('button', { name: '搜索知识库文档' })
    await find.hover()
    await expect(quick.getByRole('tooltip')).toHaveText('搜索知识库文档 · Ctrl K')
    await editor.hover()
    await quick.getByRole('button', { name: '窗口置顶' }).focus()
    await expect(quick.getByRole('tooltip')).toHaveText('窗口置顶')
    await screenshot(quick, test.info(), 'quick-tip')
    await editor.focus()
    await quick.keyboard.insertText('第一张笔记')
    await quick.keyboard.press('Control+n')
    await expect(editor).toBeEmpty()
    await expect(editor).toBeFocused()
    await quick.keyboard.insertText('第二张笔记')
    await invoke(app.main, 'toggle_quick_notes')
    await expect.poll(() => isVisible(quick)).toBe(false)
    await expect.poll(stored).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: '第一张笔记', content: '第一张笔记', visible: false }),
      expect.objectContaining({ title: '第二张笔记', content: '第二张笔记', visible: false }),
    ]))
    expect(await stored()).toHaveLength(2)
    await invoke(app.main, 'toggle_quick_notes')
    await expect.poll(() => isVisible(quick)).toBe(true)
    await expect(editor).toHaveText('第二张笔记')
    await quick.getByRole('tab', { name: '第一张笔记' }).click()
    await expect(editor).toHaveText('第一张笔记')
    await quick.getByRole('button', { name: '窗口置顶' }).click()
    await expect(quick.getByRole('button', { name: '取消置顶' })).toBeVisible()
    await quick.getByRole('button', { name: '添加到桌面' }).click()
    await expect.poll(async () => (await stored()).filter((note: { visible: boolean }) => note.visible)).toMatchObject([{ title: '第一张笔记' }])
    await expect(quick.getByRole('button', { name: '从桌面移除' })).toBeEnabled()
    await screenshot(quick, test.info(), 'quick-notes')
    await quick.keyboard.press('Control+k')
    await quick.getByRole('searchbox').fill('第二张')
    await quick.getByRole('searchbox').press('Enter')
    await expect(editor).toHaveText('第二张笔记')
    await editor.press('End')
    await quick.keyboard.insertText('补充')
    await requestGracefulExit(app)
    expect(await stored()).toContainEqual(expect.objectContaining({ content: '第二张笔记补充', visible: false }))
    await app.close()
    app = await openApp(test.info())
    const desktop = await findWindow(app.context, 'desktop-note-')
    expect(noteIdFromUrl(desktop)).toBe((await stored()).find(note => note.visible)?.id)
    await invoke(app.main, 'toggle_quick_notes')
    const restored = await findWindow(app.context, 'quick-notes')
    await expect(restored.getByRole('button', { name: '取消置顶' })).toBeVisible()
    await expect(restored.getByRole('tab', { selected: true })).toHaveText('第二张笔记补充')
    await expect(restored.locator('.quick-document article')).toHaveText('第二张笔记补充')
    await restored.keyboard.press('Control+w')
    await expect(restored.getByRole('tab', { selected: true })).toHaveText('第一张笔记')
    await restored.getByRole('button', { name: '从桌面移除' }).click()
    await expect(restored.getByRole('button', { name: '添加到桌面' })).toBeEnabled()
    await expect.poll(async () => (await stored()).every((note: { visible: boolean }) => !note.visible)).toBe(true)
    expect(await stored()).toHaveLength(2)
    await restored.keyboard.press('Control+n')
    const draft = restored.locator('.quick-editor [role=document][contenteditable=true]')
    await expect(draft).toBeFocused()
    await screenshot(restored, test.info(), 'quick-empty')
    await restored.keyboard.insertText('整理会议记录')
    await draft.press('Control+a')
    await restored.getByRole('button', { name: '加粗' }).click()
    await expect.poll(stored).toContainEqual(expect.objectContaining({ title: '整理会议记录', content: '**整理会议记录**', visible: false }))
    await screenshot(restored, test.info(), 'quick-format')
    await restored.keyboard.press('Escape')
    await expect.poll(() => isVisible(restored)).toBe(false)
  }
  finally {
    await app.close()
  }
})

test('native quick notes share the selected theme with settings and sticky windows across restarts', async () => {
  await seedConfig()
  let app = await openApp(test.info())
  try {
    await invoke(app.main, 'toggle_quick_notes')
    const quick = await findWindow(app.context, 'quick-notes')
    await quick.locator('.quick-document article').fill('主题切换保留正文')
    await quick.getByRole('button', { name: '添加到桌面' }).click()
    const sticky = await findWindow(app.context, 'desktop-note-')
    await expect(sticky.locator('.note-preview')).toHaveText('主题切换保留正文')
    await openSettings(app.main)
    const selectTheme = async (id: 'system' | 'light' | 'dark') => {
      await app.main.locator('[data-themes]').click()
      const option = app.main.locator(`[data-palette="${id}"]`)
      await option.click()
      await expect(option).toBeHidden()
    }
    const pages = [app.main, quick, sticky]
    const check = async (mode: 'dark' | 'light') => {
      for (const page of pages)
        await expect(page.locator('html')).toHaveCSS('color-scheme', mode)
      await expect(quick.locator('.quick-document article')).toHaveText('主题切换保留正文')
    }
    await selectTheme('system')
    for (const page of pages)
      await page.emulateMedia({ colorScheme: 'dark' })
    await check('dark')
    const darkPaper = await sticky.locator('.note-shell').evaluate(node => getComputedStyle(node).backgroundColor)
    await selectTheme('light')
    await check('light')
    await expect(sticky.locator('.note-shell')).not.toHaveCSS('background-color', darkPaper)
    for (const page of pages)
      await page.emulateMedia({ colorScheme: 'light' })
    await selectTheme('dark')
    await check('dark')
    await expect(app.main.locator('[data-palette="dark"]')).toHaveAttribute('aria-pressed', 'true')
    await screenshot(app.main, test.info(), 'settings-dark')
    await screenshot(quick, test.info(), 'quick-dark')
    await screenshot(sticky, test.info(), 'sticky-dark')
    await requestGracefulExit(app)
    await app.close()
    app = await openApp(test.info())
    await invoke(app.main, 'toggle_quick_notes')
    const restored = await findWindow(app.context, 'quick-notes')
    await expect(restored.locator('html')).toHaveCSS('color-scheme', 'dark')
    await expect(restored.getByRole('tab', { selected: true })).toHaveText('主题切换保留正文')
    await expect(restored.locator('.quick-document article')).toHaveText('主题切换保留正文')
  }
  finally {
    await app.close()
  }
})

test('native quick notes keep the first title and draft on a real local save failure and retry once', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  const path = resolve(dataDirectory!, 'config.json')
  try {
    await invoke(app.main, 'toggle_quick_notes')
    const quick = await findWindow(app.context, 'quick-notes')
    const editor = quick.locator('.quick-document article')
    await expect(editor).toBeFocused()
    // 只在本次启动的隔离目录中临时拒绝写入，让原生 Store 实际返回落盘失败。
    await chmod(path, 0o444)
    try {
      await editor.fill('第一行即标题')
      await expect(quick.getByRole('tab', { selected: true })).toHaveText('第一行即标题')
      await quick.keyboard.press('Control+n')
      await expect(quick.getByRole('alert')).toBeVisible()
      await expect(quick.getByRole('tab')).toHaveCount(1)
      await quick.keyboard.press('Escape')
      await expect(quick.getByRole('button', { name: '重试' })).toBeEnabled()
      await expect(editor).toHaveText('第一行即标题')
      await expect(quick.locator('.foot')).toHaveCount(0)
      expect(await isVisible(quick)).toBe(true)
      await screenshot(quick, test.info(), 'quick-retry')
    }
    finally {
      await chmod(path, 0o666)
    }
    await quick.getByRole('button', { name: '重试' }).click()
    await expect(quick.locator('.foot')).toContainText('本机保存')
    await quick.keyboard.press('Escape')
    await expect.poll(() => isVisible(quick)).toBe(false)
    const notes = JSON.parse(await readFile(path, 'utf8')).desktop_notes
    expect(notes).toEqual([expect.objectContaining({ title: '第一行即标题', content: '第一行即标题', visible: false })])
  }
  finally {
    await app.close()
  }
})

/** 暂停当前窗口的一次普通便签写入，其余窗口仍通过真实原生存储提交。 */
async function holdMarkdownEdit(page: Page) {
  type TestWindow = Window & { held: boolean, releaseWrite: () => void }
  await page.evaluate(() => {
    const state = window as unknown as TestWindow
    const original = window.fetch.bind(window)
    const gate = new Promise<void>((resolve) => {
      state.releaseWrite = resolve
    })
    window.fetch = async (input, options) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href)
      if (url.hostname === 'ipc.localhost' && decodeURIComponent(url.pathname) === '/persist_desktop_note_patches'
        && typeof options?.body === 'string' && JSON.parse(options.body).patches[0].edit && !state.held) {
        state.held = true
        await gate
      }
      return original(input, options)
    }
  })
  return {
    held: () => expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).held)).toBe(true),
    release: () => page.evaluate(() => (window as unknown as TestWindow).releaseWrite()),
  }
}

test('native quick notes prevent an older sticky editor draft from overwriting a new version', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  const path = resolve(dataDirectory!, 'config.json')
  try {
    await invoke(app.main, 'toggle_quick_notes')
    const quick = await findWindow(app.context, 'quick-notes')
    const editor = quick.locator('.quick-document article')
    await editor.fill('窗口共同原稿')
    await quick.getByRole('button', { name: '添加到桌面' }).click()
    const sticky = await findWindow(app.context, 'desktop-note-')
    await expect(quick.getByRole('button', { name: '从桌面移除' })).toBeEnabled()
    const write = await holdMarkdownEdit(sticky)
    await sticky.locator('.note-preview').dblclick()
    const text = sticky.locator('textarea.note-editor')
    await text.fill('桌面便签仍在输入的内容')
    await write.held()
    await editor.fill('快速记刚保存的内容')
    await quick.keyboard.press('Control+s')
    await expect(quick.locator('.foot')).toContainText('本机保存')
    await write.release()
    await expect(sticky.getByText(/已另存为冲突副本/)).toBeVisible()
    await expect(editor).toHaveText('快速记刚保存的内容')
    await expect(async () => {
      const notes = JSON.parse(await readFile(path, 'utf8')).desktop_notes
      expect(notes).toHaveLength(2)
      expect(notes).toEqual(expect.arrayContaining([
        expect.objectContaining({ content: '快速记刚保存的内容', visible: true }),
        expect.objectContaining({ content: '桌面便签仍在输入的内容', visible: false }),
      ]))
    }).toPass({ timeout: 2000 })
  }
  finally {
    await app.close()
  }
})

for (const action of ['edit', 'delete'] as const) {
  test(`native quick notes keep both versions when a delayed local write races a remote ${action}`, async () => {
    await seedConfig()
    const app = await openApp(test.info())
    try {
      await invoke(app.main, 'toggle_quick_notes')
      const quick = await findWindow(app.context, 'quick-notes')
      const editor = quick.locator('.quick-document article')
      await expect(editor).toBeFocused()
      const write = await holdMarkdownEdit(quick)
      await editor.fill('共同原稿')
      await expect(quick.locator('.foot')).toContainText('本机保存')
      const stored = async () => JSON.parse(await readFile(resolve(dataDirectory!, 'config.json'), 'utf8')).desktop_notes
      const [note] = await stored()
      await editor.fill('本机草稿')
      await write.held()
      await expect(quick.getByRole('tab', { selected: true })).toHaveText('本机草稿')
      const updates = action === 'edit' ? { title: '另一端', content: '另一端' } : { deletedAt: Date.now() }
      await invoke(app.main, 'persist_desktop_note_patches', { patches: [{
        noteId: note.id,
        ifUnchanged: { updatedAt: note.updatedAt },
        updates: { ...note, ...updates, updatedAt: note.updatedAt + 1000, sync: { ...note.sync, dirty: false } },
      }] })
      await editor.fill('本机草稿的最后一笔')
      await write.release()
      await expect(quick.getByRole('status')).toContainText('已另存为冲突副本')
      await expect(quick.locator('.foot')).toContainText('本机保存')
      await expect(editor).toHaveText('本机草稿的最后一笔')
      await expect(quick.getByRole('tab', { selected: true })).toContainText('冲突副本')
      await screenshot(quick, test.info(), 'quick-conflict')
      await quick.keyboard.press('Escape')
      await expect.poll(() => isVisible(quick)).toBe(false)
      await expect(async () => {
        const notes = await stored()
        expect(notes).toHaveLength(2)
        expect(notes).toContainEqual(expect.objectContaining({ id: note.id, ...updates }))
        expect(notes).toContainEqual(expect.objectContaining({
          content: '本机草稿的最后一笔',
          visible: false,
          deletedAt: null,
          sync: expect.objectContaining({ dirty: true }),
        }))
      }).toPass({ timeout: 2000 })
    }
    finally {
      await app.close()
    }
  })
}

test('native quick notes sync as hidden Markdown and follow another device without exposing Todo', async () => {
  const info = test.info()
  const server = await openSyncServer(info)
  const other = apiClient.create(syncContract)
  const email = `quick-${Date.now()}@example.test`
  const password = 'OnlyForNativeTests123!'
  let app: Awaited<ReturnType<typeof openApp>> | undefined
  try {
    await seedConfig()
    app = await openApp(info)
    const main = app.main
    await openSettings(main)
    await main.getByRole('button', { name: /账号与同步/ }).press('Enter')
    await main.locator('.auth-tabs').getByRole('button', { name: '注册', exact: true }).press('Enter')
    await main.getByPlaceholder('输入邮箱地址').fill(email)
    await main.getByPlaceholder('输入密码').fill(password)
    await main.locator('.auth-form .btn-primary').press('Enter')
    await expect(main.getByRole('button', { name: '退出登录', exact: true })).toBeVisible()
    const sync = main.locator('.setting-item').filter({ has: main.getByText('启用同步', { exact: true }) }).getByRole('checkbox')
    await sync.press('Space')
    await expect(sync).toBeChecked()
    checked(await other.init({ baseUrl: server.url, auth: { storage: apiClient.tokenStorage.memory(), terminalType: 'web' } }))
    checked(await apiClient.createAuthActions(other).login({ identifier: email, password }))

    await main.getByRole('button', { name: '快速记', exact: true }).press('Enter')
    const quick = await findWindow(app.context, 'quick-notes')
    const editor = quick.locator('.quick-editor [role=document][contenteditable=true]')
    await expect(editor).toBeFocused()
    await editor.fill('同步快速记')
    const remote = async () => checked(await other.notes.list({})).find(row => row.title === '同步快速记')
    await expect.poll(remote, { timeout: 25_000 }).toMatchObject({ bounds: { visible: false }, content: '同步快速记' })
    await expect(quick.locator('.foot')).toContainText('已同步')
    const original = (await remote())!
    const updated = Math.max(original.updated_at + 1, Date.now())
    checked(await other.notes.reconcile({ notes: [
      { ...original, content: '# 第二台设备\n\n更新了快速记', updated_at: updated, expected_updated_at: original.updated_at },
      { ...original, id: 'quick-test-todo', title: '排除待办', bounds: { kind: 'todo', visible: false }, content: '- [ ] Test', updated_at: updated, expected_updated_at: null },
    ] }))
    await expect(editor.getByRole('heading', { name: '第二台设备' })).toBeVisible({ timeout: 25_000 })
    await quick.keyboard.press('Control+k')
    await expect(quick.locator('.results button')).toHaveCount(1)
    await expect(quick.locator('.results')).not.toContainText('排除待办')
    await quick.keyboard.press('Escape')
    await main.getByRole('button', { name: '退出登录', exact: true }).press('Enter')
    await expect(editor).toHaveText('')
    await expect(quick.getByRole('tab', { name: '同步快速记' })).toHaveCount(0)
  }
  finally {
    if (app) {
      await invoke(app.main, 'clear_cloud_tokens', { serverUrl: server.url }).catch(() => {})
      await app.close()
    }
    await other.close()
    await server.close()
  }
})

test('native chat stays visible when a slow first load completes after switching views', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  try {
    let started = false
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, async (route) => {
      started = true
      await gate
      await route.fulfill({ contentType: 'text/html', body: chatPage })
    })
    const chat = app.main.getByRole('button', { name: 'ChatGPT', exact: true })
    await chat.press('Enter')
    await expect.poll(() => started).toBe(true)
    await openSettings(app.main)
    await chat.press('Enter')
    await expect(app.main.locator('.chat-container')).toBeVisible()
    finish()
    const page = await findWindow(app.context, 'ai-chat-chatgpt')
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
    await expect(app.main.locator('.chat-container .loading-spinner')).toBeHidden()
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible')
  }
  finally {
    finish()
    await app.close()
  }
})

test('native chat recovers when the first connection fails after the loading indicator disappears', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  let finish!: () => void
  const delay = new Promise<void>((resolve) => {
    finish = resolve
  })
  try {
    let requests = 0
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, async (route) => {
      if (++requests === 1) {
        await delay
        return route.abort('namenotresolved')
      }
      return route.fulfill({ contentType: 'text/html', body: chatPage })
    })
    await app.main.getByRole('button', { name: 'ChatGPT', exact: true }).press('Enter')
    await expect.poll(() => requests).toBe(1)
    await expect(app.main.locator('.chat-container .loading-spinner')).toBeHidden({ timeout: 15_000 })
    expect(requests).toBe(1)
    finish()
    await expect.poll(() => requests).toBe(2)
    const child = await findWindow(app.context, 'ai-chat-chatgpt')
    await expect(child.getByRole('textbox', { name: 'Message' })).toBeVisible()
    await expect.poll(() => child.evaluate(() => document.visibilityState)).toBe('visible')
    expect(requests).toBe(2)
  }
  finally {
    finish()
    await app.close()
  }
})

test('native chat waits for the viewport to recover without reloading the document', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  try {
    let requests = 0
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, async (route) => {
      requests++
      // 模拟窗口恢复时，网页已返回、主窗口内容区仍未排好尺寸。
      await app.main.locator('.main-content').evaluate(el => el.style.maxHeight = '0px')
      await route.fulfill({ contentType: 'text/html', body: chatPage })
    })
    await app.main.getByRole('button', { name: 'ChatGPT', exact: true }).press('Enter')
    const child = await findWindow(app.context, 'ai-chat-chatgpt')
    await expect.poll(() => child.evaluate(() => document.readyState)).toBe('complete')
    await app.main.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(app.main.locator('.chat-container .loading-spinner')).toBeAttached()
    await app.main.locator('.main-content').evaluate(el => el.style.removeProperty('max-height'))
    await expect(app.main.locator('.chat-container .loading-spinner')).toBeHidden()
    await expect.poll(() => child.evaluate(() => document.visibilityState)).toBe('visible')
    await expect(app.main.locator('.chat-container [role=alert]')).toBeHidden()
    expect(requests).toBe(1)
  }
  finally {
    await app.close()
  }
})

test('native translation restores a missing native view and retains input on the next switch', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  try {
    let requests = 0
    await app.context.route('https://translate.google.com/**', (route) => {
      requests++
      return route.fulfill({ contentType: 'text/html', body: translationPage })
    })
    const translate = app.main.locator('.sidebar').getByRole('button', { name: '翻译', exact: true })
    await translate.press('Enter')
    const first = await findWindow(app.context, 'translator-google')
    await expect.poll(() => first.evaluate(() => document.visibilityState)).toBe('visible')
    await openSettings(app.main)
    await invoke(app.main, 'close_child_webview', { payload: { id: 'translator-google' } })
    await expect.poll(() => first.isClosed()).toBe(true)
    await translate.press('Enter')
    const second = await findWindow(app.context, 'translator-google')
    const input = second.getByRole('textbox', { name: 'Source text' })
    await expect.poll(() => second.evaluate(() => document.visibilityState)).toBe('visible')
    await input.fill('translation draft')
    await openSettings(app.main)
    await translate.press('Enter')
    await expect.poll(() => second.evaluate(() => document.visibilityState)).toBe('visible')
    await expect(input).toHaveValue('translation draft')
    await expect(app.main.locator('.translation-container .error-overlay')).toBeHidden()
    expect(requests).toBe(2)
  }
  finally {
    await app.close()
  }
})

test('native chat stops after one retry on a confirmed connection failure and keeps manual reload', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  try {
    let online = false
    let requests = 0
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, (route) => {
      requests++
      return online ? route.fulfill({ contentType: 'text/html', body: chatPage }) : route.abort('namenotresolved')
    })
    await app.main.getByRole('button', { name: 'ChatGPT', exact: true }).press('Enter')
    const reload = app.main.getByRole('button', { name: '重新加载', exact: true })
    await expect(reload).toBeVisible()
    expect(requests).toBe(2)
    online = true
    await reload.press('Enter')
    const child = await findWindow(app.context, 'ai-chat-chatgpt')
    await expect.poll(() => child.evaluate(() => document.visibilityState)).toBe('visible')
    await expect(child.getByRole('textbox', { name: 'Message' })).toBeVisible()
    await expect(reload).toBeHidden()
    expect(requests).toBe(3)
  }
  finally {
    await app.close()
  }
})

test('native chat reload recreates a missing model webview and restores its visibility', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  try {
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, route => route.fulfill({ contentType: 'text/html', body: chatPage }))
    await app.main.getByRole('button', { name: 'ChatGPT', exact: true }).press('Enter')
    const first = await findWindow(app.context, 'ai-chat-chatgpt')
    await expect.poll(() => first.evaluate(() => document.visibilityState)).toBe('visible')
    await invoke(app.main, 'close_child_webview', { payload: { id: 'ai-chat-chatgpt' } })
    await expect.poll(() => first.isClosed()).toBe(true)
    await app.main.getByRole('button', { name: '刷新', exact: true }).press('Enter')
    const second = await findWindow(app.context, 'ai-chat-chatgpt')
    await expect(second.getByRole('textbox', { name: 'Message' })).toBeVisible()
    await expect.poll(() => second.evaluate(() => document.visibilityState)).toBe('visible')
  }
  finally {
    await app.close()
  }
})

test('native remote providers cannot access desktop IPC or load local URLs', async () => {
  const testInfo = test.info()
  await seedConfig()
  const app = await openApp(testInfo)
  try {
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, route => route.fulfill({ contentType: 'text/html', body: chatPage }))
    await app.main.getByRole('button', { name: 'ChatGPT', exact: true }).press('Enter')
    const provider = await findWindow(app.context, 'ai-chat-chatgpt')
    await expect(provider.getByRole('textbox', { name: 'Message' })).toBeVisible()
    await provider.getByRole('textbox', { name: 'Message' }).click({ button: 'right' })
    await expect(provider.getByRole('menuitem', { name: '粘贴' })).toBeVisible()
    await provider.keyboard.press('Escape')
    const denied = await invoke(provider, 'plugin:event|emit', { event: 'e2e:remote-probe', payload: null })
      .then(() => null, error => String(error))
    expect(denied).toMatch(/not allowed|denied|forbidden/i)
    const rejected: string[] = []
    for (const url of ['file:///C:/Windows/win.ini', 'data:text/html,local', 'tauri://localhost']) {
      const error = await invoke(app.main, 'ensure_child_webview', { payload: { id: 'ai-chat-invalid', url } })
        .then(() => null, error => String(error))
      expect(error).toMatch(/HTTP\(S\)/)
      rejected.push(url.split(':')[0])
    }
    await testInfo.attach('remote-native-boundary', { body: JSON.stringify({ denied, rejected }), contentType: 'application/json' })
  }
  finally {
    await app.close()
  }
})

test('native selection collection reports a denied clipboard write without trying a second copy', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  try {
    // 在主窗口注入拒绝写入的夹具，不操作使用者的系统剪贴板。
    await app.main.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            const { dataset } = document.body
            dataset.writeAttempts = String(Number(dataset.writeAttempts ?? 0) + 1)
            throw new DOMException('E2E simulated clipboard denial', 'NotAllowedError')
          },
        },
      })
      document.execCommand = () => {
        document.body.dataset.copyFallback = 'called'
        return true
      }
    })
    await invoke(app.main, 'show_selection_toolbar', { text: 'Clipboard fixture', position: { x: 400, y: 360 } })
    const toolbar = await findWindow(app.context, 'selection-toolbar')
    const collect = toolbar.getByRole('button', { name: '收藏', exact: true })
    await expect(collect).toBeEnabled()
    await collect.dispatchEvent('click')
    await expect(app.main.locator('.error-toast')).toContainText('复制到剪贴板失败')
    await expect(app.main.locator('body')).toHaveAttribute('data-write-attempts', '1')
    await expect(app.main.locator('body')).not.toHaveAttribute('data-copy-fallback')
  }
  finally {
    await app.close()
  }
})

test('native translation and explanation display the current request', async () => {
  const testInfo = test.info()
  await seedConfig()
  const app = await openApp(testInfo)
  try {
    await app.context.route('https://translate.google.com/**', route => route.fulfill({ contentType: 'text/html', body: translationPage }))
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, route => route.fulfill({ contentType: 'text/html', body: chatPage }))

    const translationButton = app.main.locator('.sidebar').getByRole('button', { name: '翻译', exact: true })
    const openedAt = performance.now()
    await translationButton.press('Enter')
    await expect(app.main.locator('.translation-container')).toBeVisible()
    const translate = await findWindow(app.context, 'translator-google')
    await expect(translate.getByRole('textbox', { name: 'Source text' })).toBeVisible()
    const coldMs = Math.round(performance.now() - openedAt)
    await openSettings(app.main)
    await expect.poll(() => isVisible(app.main)).toBe(true)
    const reopenedAt = performance.now()
    await translationButton.press('Enter')
    await expect(app.main.locator('.translation-container')).toBeVisible()
    await expect(app.main.locator('.translation-container .loading-overlay')).toBeHidden()
    await testInfo.attach('translation-open-timing', {
      body: JSON.stringify({ coldMs, warmMs: Math.round(performance.now() - reopenedAt) }),
      contentType: 'application/json',
    })
    await openSettings(app.main)

    let pinned: Page | undefined
    let requestIndex = 0
    for (const [action, text, output] of [
      ['翻译', 'first translation', '译文 first translation'],
      ['翻译', 'second translation', '译文 second translation'],
      ['解释', 'selection from another app', '解释 selection from another app'],
    ]) {
      if (action === '解释') {
        await invoke(app.main, 'hide_window')
        await expect.poll(() => isVisible(app.main)).toBe(false)
      }
      await invoke(app.main, 'show_selection_toolbar', { text, position: { x: 400, y: 360 } })
      const toolbar = await findWindow(app.context, 'selection-toolbar')
      const button = toolbar.getByRole('button', { name: action, exact: true })
      await expect(button).toBeEnabled()
      if (text === 'first translation') {
        await screenshot(toolbar, testInfo, 'selection-toolbar')
      }
      await button.dispatchEvent('click')
      const resultLabel = pinned ? `selection-result-${requestIndex}` : 'selection-result'
      const result = await findWindow(app.context, resultLabel)
      requestIndex++
      await expect(result.locator('.original-content')).toHaveText(text)
      if (action === '解释') {
        const provider = await findWindow(app.context, 'ai-chat-chatgpt')
        const expectedPrompt = `请解释以下内容：\n\n${text}`
        const readSubmitted = async () => JSON.parse(await provider.locator('#sent-prompts').textContent() ?? '[]')
        await expect.poll(readSubmitted).toEqual([expectedPrompt])
        expect(await provider.locator('#composed-prompt').textContent()).toBe(expectedPrompt)
        await expect(provider.getByRole('textbox', { name: 'Message' })).toHaveText('')
        await expect(provider.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
        await expect(result.locator('.result-markdown')).toHaveText(output)
        expect(await readSubmitted()).toEqual([expectedPrompt])
        expect(await provider.locator('#submit-attempts').textContent()).toBe('1')
        await testInfo.attach('floating-explanation-submission', {
          body: JSON.stringify({ composed: expectedPrompt, submitted: await readSubmitted() }, null, 2),
          contentType: 'application/json',
        })
      }
      else {
        await expect(result.locator('.result-markdown')).toContainText(output)
      }
      if (text === 'first translation') {
        await result.getByRole('button', { name: '钉住', exact: true }).press('Enter')
        await expect(result.getByRole('button', { name: '取消钉住' })).toBeVisible()
        pinned = result
      }
      if (text !== 'first translation') {
        await screenshot(result, testInfo, action === '翻译' ? 'floating-translation' : 'floating-explanation')
        await expect(pinned!.locator('.result-markdown')).toContainText('译文 first translation')
        await result.getByRole('button', { name: '关闭', exact: true }).press('Enter')
        await expect.poll(() => result.isClosed()).toBe(true)
      }
    }
  }
  finally {
    await app.close()
  }
})

test('native floating explanation retries a definitely unsent prompt in the main window', async () => {
  const testInfo = test.info()
  await seedConfig()
  const app = await openApp(testInfo)
  try {
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, route => route.fulfill({ contentType: 'text/html', body: chatPage }))
    await app.main.getByRole('button', { name: 'ChatGPT', exact: true }).press('Enter')
    const provider = await findWindow(app.context, 'ai-chat-chatgpt')
    await expect(provider.getByRole('textbox', { name: 'Message' })).toBeVisible()
    const allowSend = (allow: boolean) => provider.evaluate(allow => window.dispatchEvent(new CustomEvent('allow-send', { detail: allow })), allow)
    await allowSend(false)

    const text = 'Explain this once after the Send control is available.'
    const expectedPrompt = `请解释以下内容：\n\n${text}`
    await invoke(app.main, 'hide_window')
    await expect.poll(() => isVisible(app.main)).toBe(false)
    await invoke(app.main, 'show_selection_toolbar', { text, position: { x: 400, y: 360 } })
    const toolbar = await findWindow(app.context, 'selection-toolbar')
    await expect(toolbar.getByRole('button', { name: '解释', exact: true })).toBeEnabled()
    await toolbar.getByRole('button', { name: '解释', exact: true }).dispatchEvent('click')
    const result = await findWindow(app.context, 'selection-result')
    const retry = result.getByRole('button', { name: '在主窗口重试发送', exact: true })
    await expect(retry).toBeVisible()
    expect(await provider.locator('#composed-prompt').textContent()).toBe(expectedPrompt)
    expect(JSON.parse(await provider.locator('#sent-prompts').textContent() ?? '[]')).toEqual([])
    expect(await provider.locator('#submit-attempts').textContent()).toBe('0')

    await allowSend(true)
    await retry.press('Enter')
    await expect.poll(async () => JSON.parse(await provider.locator('#sent-prompts').textContent() ?? '[]')).toEqual([expectedPrompt])
    await expect(provider.locator('[data-message-author-role="assistant"] .markdown')).toHaveText(`解释 ${text}`)
    await expect(provider.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
    expect(JSON.parse(await provider.locator('#sent-prompts').textContent() ?? '[]')).toEqual([expectedPrompt])
    expect(await provider.locator('#submit-attempts').textContent()).toBe('1')
    await expect.poll(() => isVisible(result)).toBe(false)
    await expect.poll(() => isVisible(app.main)).toBe(true)
  }
  finally {
    await app.close()
  }
})

test('native floating explanation does not retry an unconfirmed submission', async () => {
  const testInfo = test.info()
  await seedConfig()
  const app = await openApp(testInfo)
  const injectionLogs: string[] = []
  try {
    await app.context.route(/^https:\/\/(?:chat\.openai\.com|chatgpt\.com)\//, route => route.fulfill({ contentType: 'text/html', body: chatPage }))
    await app.main.getByRole('button', { name: 'ChatGPT', exact: true }).press('Enter')
    const provider = await findWindow(app.context, 'ai-chat-chatgpt')
    provider.on('console', message => injectionLogs.push(`${message.type()}: ${message.text()}`))
    await expect(provider.getByRole('textbox', { name: 'Message' })).toBeVisible()
    await provider.evaluate(() => window.dispatchEvent(new CustomEvent('accept-submit', { detail: false })))

    const text = 'The provider does not acknowledge this submission.'
    const expectedPrompt = `请解释以下内容：\n\n${text}`
    await invoke(app.main, 'hide_window')
    await expect.poll(() => isVisible(app.main)).toBe(false)
    await invoke(app.main, 'show_selection_toolbar', { text, position: { x: 400, y: 360 } })
    const toolbar = await findWindow(app.context, 'selection-toolbar')
    await expect(toolbar.getByRole('button', { name: '解释', exact: true })).toBeEnabled()
    await toolbar.getByRole('button', { name: '解释', exact: true }).dispatchEvent('click')
    const result = await findWindow(app.context, 'selection-result')
    const open = result.getByRole('button', { name: '在主窗口中打开', exact: true })
    try {
      await expect(open).toBeVisible()
    }
    catch (error) {
      await screenshot(result, testInfo, 'unconfirmed-submission-stalled')
      await testInfo.attach('unconfirmed-submission-stalled-state', {
        body: JSON.stringify({
          native: await invoke(result, 'get_selection_result_state'),
          provider: await provider.evaluate(() => ({
            readyState: document.readyState,
            visibility: document.visibilityState,
            attempts: document.querySelector('#submit-attempts')?.textContent,
            submitted: document.querySelector('#sent-prompts')?.textContent,
            composed: document.querySelector('#composed-prompt')?.textContent,
          })),
        }),
        contentType: 'application/json',
      })
      throw error
    }
    await testInfo.attach('unconfirmed-submission-native-state', {
      body: JSON.stringify(await invoke(result, 'get_selection_result_state')),
      contentType: 'application/json',
    })
    await expect(result.getByRole('button', { name: '在主窗口重试发送', exact: true })).toHaveCount(0)
    expect(await provider.locator('#composed-prompt').textContent()).toBe(expectedPrompt)
    expect(await provider.locator('#submit-attempts').textContent()).toBe('1')

    await provider.evaluate(() => window.dispatchEvent(new CustomEvent('accept-submit', { detail: true })))
    await open.press('Enter')
    await expect.poll(() => isVisible(result)).toBe(false)
    await expect.poll(() => isVisible(app.main)).toBe(true)
    await expect.poll(async () =>
      // Rendered paragraphs retain the prompt line breaks; textContent concatenates them.
      // eslint-disable-next-line unicorn/prefer-dom-node-text-content
      (await provider.getByRole('textbox', { name: 'Message' }).innerText()).replace(/\n{2,}/g, '\n\n'),
    ).toBe(expectedPrompt)
    expect(JSON.parse(await provider.locator('#sent-prompts').textContent() ?? '[]')).toEqual([])
    expect(await provider.locator('#submit-attempts').textContent()).toBe('1')
  }
  finally {
    await testInfo.attach('unconfirmed-submission-injection-log', { body: injectionLogs.join('\n'), contentType: 'text/plain' })
    await app.close()
  }
})

test('native Gemini sends the explanation before unrelated page resources finish', async () => {
  const testInfo = test.info()
  await seedConfig('gemini')
  const app = await openApp(testInfo)
  let releasePendingImage: (() => void) | undefined
  let pendingImageRequested = false
  let pendingImageCompleted = false
  const pendingImage = new Promise<void>((resolve) => {
    releasePendingImage = resolve
  })
  try {
    const geminiPage = chatPage
      .replace('<div id="prompt-textarea" class="ProseMirror"', '<rich-textarea><div id="prompt-textarea" class="ql-editor"')
      .replace('<p><br></p></div>', '<p><br></p></div></rich-textarea>')
      .replace('type="submit" disabled>Send', 'type="submit" aria-label="发送" disabled>Send')
      .replace(
        '<div class="markdown"><p></p></div>',
        '<message-content class="markdown"><p></p></message-content>',
      )
    await app.context.route('https://gemini.google.com/ai-ask-pending-image.png', async (route) => {
      pendingImageRequested = true
      await pendingImage
      await route.abort().catch(() => {})
    })
    app.context.on('requestfinished', (request) => {
      if (request.url() === 'https://gemini.google.com/ai-ask-pending-image.png') {
        pendingImageCompleted = true
      }
    })
    app.context.on('requestfailed', (request) => {
      if (request.url() === 'https://gemini.google.com/ai-ask-pending-image.png') {
        pendingImageCompleted = true
      }
    })
    await app.context.route('https://gemini.google.com/', route => route.fulfill({
      contentType: 'text/html',
      body: `${geminiPage}<img src="/ai-ask-pending-image.png" alt="">`,
    }))
    await invoke(app.main, 'hide_window')
    await expect.poll(() => isVisible(app.main)).toBe(false)

    const text = 'A triangle has three sides.'
    const expectedPrompt = `请解释以下内容：\n\n${text}`
    await invoke(app.main, 'show_selection_toolbar', { text, position: { x: 400, y: 360 } })
    const toolbar = await findWindow(app.context, 'selection-toolbar')
    const explain = toolbar.getByRole('button', { name: '解释', exact: true })
    await expect(explain).toBeEnabled()
    await explain.dispatchEvent('click')
    const result = await findWindow(app.context, 'selection-result')
    const provider = await findWindow(app.context, 'ai-chat-gemini')
    await expect.poll(() => provider.evaluate(() => document.readyState)).toBe('interactive')
    await expect(result.locator('.result-markdown')).toHaveText(`解释 ${text}`)
    expect(await provider.locator('#submission-document-state').textContent()).toBe('interactive')
    expect(pendingImageRequested).toBe(true)
    expect(pendingImageCompleted).toBe(false)
    expect(JSON.parse(await provider.locator('#sent-prompts').textContent() ?? '[]')).toEqual([expectedPrompt])
    expect(await provider.locator('#submit-attempts').textContent()).toBe('1')
    await screenshot(result, testInfo, 'floating-gemini-before-full-load')
  }
  finally {
    releasePendingImage?.()
    await app.close()
  }
})

test('native library keeps editor selections during autosave with global selection enabled', async () => {
  await seedConfig()
  const app = await openApp(test.info())
  const page = app.main
  try {
    await page.locator('[data-knowledge]').click()
    const library = page.locator('.library')
    await library.locator('[data-new]').first().click()
    const article = library.locator('article[role=document][contenteditable=true]')
    await article.focus()
    await page.keyboard.insertText('记录本周计划')
    await page.keyboard.press('Shift+Home')
    await page.waitForTimeout(650)
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('记录本周计划')
    await article.locator('p').click({ clickCount: 3 })
    const bold = library.locator('.inline-tools button').first()
    await bold.hover()
    await page.waitForTimeout(650)
    expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe('记录本周计划')
    const state = await invoke<{ last_text: string | null }>(page, 'get_selection_toolbar_state')
    expect(state.last_text).toBeFalsy()
    await bold.click()
    await expect(article.locator('strong,b')).toHaveText('记录本周计划')
    await article.click()
    expect(await page.evaluate(() => getSelection()?.isCollapsed)).toBe(true)

    await invoke(page, 'toggle_quick_notes')
    const quick = await findWindow(app.context, 'quick-notes')
    await quick.keyboard.press('Control+n')
    const quickEditor = quick.locator('.quick-editor [role=document][contenteditable=true]')
    await quickEditor.focus()
    await quick.keyboard.insertText('快速记选区')
    await quick.keyboard.press('Shift+Home')
    const format = quick.locator('.format button').first()
    await format.hover()
    await quick.waitForTimeout(650)
    expect(await quick.evaluate(() => getSelection()?.toString())).toBe('快速记选区')
    await format.click()
    await expect(quickEditor.locator('strong,b')).toHaveText('快速记选区')
  }
  finally {
    await app.close()
  }
})

test('native library edits files and tasks without pinning, preserves selection and confirms deletion', async () => {
  const info = test.info()
  await seedConfig('chatgpt', false)
  const folder = info.outputPath('documents')
  await mkdir(folder, { recursive: true })
  const source = '# 项目会议\n\n正文选区测试\n'
  await writeFile(resolve(folder, '项目会议.md'), source)
  await writeFile(resolve(folder, '项目例会.md'), '另一个文件')
  await writeFile(resolve(folder, '格式样本.md'), '---\n')
  const app = await openApp(info)
  const page = app.main
  try {
    await page.locator('[data-knowledge]').click()
    const library = page.locator('.library')
    await library.locator('[data-location]').click()
    await page.locator('#library-path').fill(folder)
    await page.locator('[data-apply]').click()
    await expect(library.locator('.entry')).toHaveCount(3)
    const row = library.locator('.entry').filter({ hasText: '项目会议' })
    await row.click()
    await expect(row.locator('.sample')).not.toContainText('项目会议')
    const article = library.locator('article[role=document]')
    await expect(article).toHaveText('正文选区测试')
    const divider = library.locator('[role=separator]').first()
    const before = Number(await divider.getAttribute('aria-valuenow'))
    await divider.press('ArrowRight')
    await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBeGreaterThan(before)
    await row.click({ button: 'right' })
    await screenshot(page, info, 'library-menu')
    await page.getByRole('menuitem', { name: '重命名' }).click()
    const title = library.locator('[data-title]')
    await expect(title).toBeFocused()
    await title.fill('项目例会')
    await library.locator('[data-save]').click()
    await expect(library.locator('footer')).toContainText('项目例会 (2).md')
    await expect(article.locator('h1')).toHaveText('项目会议')
    expect(await readFile(resolve(folder, '项目例会 (2).md'), 'utf8')).toBe(source)
    expect(await readFile(resolve(folder, '项目例会.md'), 'utf8')).toBe('另一个文件')
    await title.fill('项目会议')
    await library.locator('[data-save]').click()
    await expect(article).toHaveText('正文选区测试')
    // 拖选段落中间的文字，松手后跨过全局划词监听器的防抖时间，再移向工具栏。
    const drag = await article.locator('p').evaluate((paragraph) => {
      const range = document.createRange()
      range.setStart(paragraph.firstChild!, 2)
      range.setEnd(paragraph.firstChild!, 4)
      const rect = range.getBoundingClientRect()
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 }
    })
    await page.mouse.move(drag.left, drag.y)
    await page.mouse.down()
    await page.mouse.move(drag.right, drag.y, { steps: 8 })
    await page.mouse.up()
    const selectedText = () => page.evaluate(() => getSelection()?.toString())
    expect(await selectedText()).toBe('选区')
    const bold = library.locator('.inline-tools button').first()
    const box = (await bold.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height + 5, { steps: 18 })
    await page.waitForTimeout(650)
    expect(await selectedText()).toBe('选区')
    await bold.hover()
    expect(await selectedText()).toBe('选区')
    await screenshot(page, info, 'library-selection')
    await bold.click()
    await expect(article.locator('strong,b')).toHaveText('选区')
    await screenshot(page, info, 'library-editor')
    await library.locator('[data-save]').click()
    await expect.poll(() => readFile(resolve(folder, '项目会议.md'), 'utf8')).toContain('# 项目会议\n\n正文**选区**测试')
    await library.locator('[data-delete]').click()
    const confirm = page.locator('dialog.ask-delete')
    await expect(confirm).toBeVisible()
    await screenshot(page, info, 'library-delete')
    await page.keyboard.press('Escape')
    await expect(confirm).toHaveCount(0)
    await library.locator('.entry').filter({ hasText: '格式样本' }).click()
    await expect(library.locator('[data-markdown]')).toBeEditable()
    await library.locator('[data-todo]').click()
    await expect(library.locator('.task-editor')).toBeVisible()
    await title.fill('重点事项')
    await library.locator('.task-editor > button').click()
    const add = library.locator('.todo-add')
    await add.fill('第一项')
    await add.press('Enter')
    await library.locator('[data-save]').click()
    await expect(library.locator('[data-pin]')).toHaveAttribute('aria-pressed', 'false')
    const task = library.locator('[data-task-row="0"]')
    await task.locator('input[type=checkbox]').click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: '添加子任务' })).toBeVisible()
    await screenshot(page, info, 'library-task-menu')
    await page.getByRole('menuitem', { name: '标记为已完成' }).click()
    await expect(task.locator('input[type=checkbox]')).toBeChecked()
    await task.locator('input[type=checkbox]').click()
    await screenshot(page, info, 'library-todo')
    await library.locator('[data-pin]').click()
    const sticky = await findWindow(app.context, 'desktop-note-')
    await expect(sticky.locator('.todo-items')).toContainText('第一项')
    await library.locator('[data-pin]').click()
    await expect.poll(() => sticky.isClosed()).toBe(true)
    await expect(library.locator('.entry').filter({ hasText: '重点事项' })).toHaveCount(1)
    await library.locator('[data-delete]').click()
    await confirm.getByRole('button', { name: '删除', exact: true }).click()
    await expect(library.locator('.entry').filter({ hasText: '重点事项' })).toHaveCount(0)
    await invoke(page, 'toggle_quick_notes')
    const quick = await findWindow(app.context, 'quick-notes')
    await quick.locator('.tab.selected').click({ button: 'right' })
    await expect(quick.getByRole('menuitem', { name: '新建文档' })).toBeVisible()
    await screenshot(quick, info, 'quick-menu')
    await quick.keyboard.press('Escape')
    await quick.locator('[data-find]').click()
    await quick.locator('.results button').filter({ hasText: '格式样本' }).click()
    await expect(quick.locator('[data-markdown]')).toBeEditable()
    await quick.locator('[data-markdown]').fill('可以继续编辑')
    await quick.keyboard.press('Control+s')
    await screenshot(quick, info, 'quick-source')
  }
  finally {
    await app.close()
  }
})
