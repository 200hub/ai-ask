import type { InjectionAction } from '$lib/types/injection'
import type { AIPlatform, TranslationPlatform } from '$lib/types/platform'
import { DEFAULT_CONFIG } from '$lib/types/config'
import { SELECTION_RESULT_WINDOW, TIMING } from '$lib/utils/constants'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const invokeMock = vi.fn()

vi.mock('$lib/i18n', () => ({
  i18n: {
    t: (key: string) => key,
  },
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}))

const appStateMock = {
  switchToTranslationView: vi.fn(),
  switchToChatView: vi.fn(),
  setError: vi.fn(),
}

vi.mock('$lib/stores/app.svelte', () => ({
  appState: appStateMock,
}))

const configStoreMock = {
  config: { ...DEFAULT_CONFIG },
}

vi.mock('$lib/stores/config.svelte', () => ({
  configStore: configStoreMock,
}))

const translationPlatform: TranslationPlatform = {
  id: 'google',
  name: 'Google Translate',
  icon: 'google-icon',
  url: 'https://translate.google.com',
  enabled: true,
  supportLanguages: ['en', 'zh-CN'],
}

const translationStoreMock = {
  getPlatformById: vi.fn<(id: string) => TranslationPlatform | null>(),
  setCurrentPlatform: vi.fn(),
}

vi.mock('$lib/stores/translation.svelte', () => ({
  translationStore: translationStoreMock,
}))

const aiPlatform: AIPlatform = {
  id: 'chatgpt',
  name: 'ChatGPT',
  icon: 'chatgpt-icon',
  url: 'https://chat.openai.com',
  enabled: true,
  isCustom: false,
  sortOrder: 1,
  selectionToolbarAvailable: true,
}

const platformsStoreMock = {
  getPlatformById: vi.fn<(id: string) => AIPlatform | null>(),
}

vi.mock('$lib/stores/platforms.svelte', () => ({
  platformsStore: platformsStoreMock,
}))

const generateInjectionScriptMock = vi.fn<(actions: InjectionAction[]) => string>()

vi.mock('$lib/utils/injection', () => ({
  generateInjectionScript: generateInjectionScriptMock,
}))

type SelectionActionsModule = typeof import('$lib/utils/selection-actions')
let selectionActions: SelectionActionsModule

beforeEach(async () => {
  vi.resetModules()

  invokeMock.mockReset()
  generateInjectionScriptMock.mockReset()
  generateInjectionScriptMock.mockImplementation(() => 'generated-script')

  appStateMock.switchToTranslationView.mockReset()
  appStateMock.switchToChatView.mockReset()
  appStateMock.setError.mockReset()

  translationStoreMock.getPlatformById.mockReset()
  translationStoreMock.getPlatformById.mockImplementation((id: string) =>
    id === translationPlatform.id ? translationPlatform : null,
  )

  platformsStoreMock.getPlatformById.mockReset()
  platformsStoreMock.getPlatformById.mockImplementation((id: string) =>
    id === aiPlatform.id ? aiPlatform : null,
  )

  configStoreMock.config = { ...DEFAULT_CONFIG }
  configStoreMock.config.currentTranslator = translationPlatform.id
  configStoreMock.config.locale = 'zh-CN'
  configStoreMock.config.selectionToolbarDefaultPlatformId = null
  configStoreMock.config.lastUsedPlatform = null
  configStoreMock.config.defaultPlatform = null

  invokeMock.mockImplementation(async (command) => {
    switch (command) {
      case 'wait_child_webview_ready':
        return true
      case 'allocate_selection_request_id':
        return 42
      case 'run_selection_injection':
        return { success: true, submitted: true }
    }
  })

  selectionActions = await import('$lib/utils/selection-actions')
})

describe('selection-actions', () => {
  it('注入翻译文本时使用共享模板并定位正确的 WebView', async () => {
    // 执行翻译（现在是异步的，立即返回）
    await selectionActions.executeTranslation('Hello world', translationPlatform.id)

    // 视图应该立即切换
    expect(appStateMock.switchToTranslationView).toHaveBeenCalledOnce()

    expect(invokeMock).toHaveBeenCalledWith('wait_child_webview_ready', {
      payload: { id: 'translator-google' },
      timeoutMs: TIMING.CHILD_WEBVIEW_READY_TIMEOUT_MS,
    })

    // 等待异步注入完成
    await vi.waitFor(
      () => {
        expect(generateInjectionScriptMock).toHaveBeenCalledOnce()
      },
      { timeout: 1000 },
    )

    const lastCall = generateInjectionScriptMock.mock.calls.at(-1)
    expect(lastCall).toBeDefined()

    const actions = (lastCall?.[0] ?? []) as InjectionAction[]
    expect(actions).toHaveLength(1)

    const fillAction = actions[0]
    expect(fillAction).toBeDefined()
    if (!fillAction || fillAction.type !== 'fill') {
      throw new Error('Expected fill action as first action')
    }

    expect(fillAction.selector).toContain('textarea[aria-label*="Source text"]')
    expect(fillAction.content).toBe('Hello world')

    expect(invokeMock).toHaveBeenCalledWith('evaluate_child_webview_script', {
      payload: {
        id: 'translator-google',
        script: 'generated-script',
      },
    })
    expect(appStateMock.setError).not.toHaveBeenCalled()
  })

  it('当翻译平台不可用时提示用户启用平台', async () => {
    translationStoreMock.getPlatformById.mockReturnValueOnce(null)

    await selectionActions.executeTranslation('Hello world', translationPlatform.id)

    expect(appStateMock.setError).toHaveBeenCalledWith(
      'errors.selectionToolbar.noTranslatorConfigured',
    )
    expect(generateInjectionScriptMock).not.toHaveBeenCalled()
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('翻译执行失败时会提示错误', async () => {
    // Mock wait_child_webview_ready 成功，但后续的 evaluate_child_webview_script 失败
    invokeMock
      .mockResolvedValueOnce(true) // wait_child_webview_ready
      .mockRejectedValueOnce(new Error('boom')) // evaluate_child_webview_script

    // 执行翻译（现在是异步的，立即返回）
    await selectionActions.executeTranslation('Text to translate', translationPlatform.id)

    // 等待异步错误处理完成
    await vi.waitFor(
      () => {
        expect(appStateMock.setError).toHaveBeenCalledWith(
          'errors.selectionToolbar.translationFailed',
        )
      },
      { timeout: 1000 },
    )
  })

  it('aI 解释时复用聊天模板并注入提示词', async () => {
    configStoreMock.config.locale = 'en-US'

    // 执行解释（现在是异步的，立即返回）
    await selectionActions.executeExplanation('Why is the sky blue?', aiPlatform.id)

    // 视图应该立即切换
    expect(appStateMock.switchToChatView).toHaveBeenCalledWith(aiPlatform)

    // 等待异步注入完成
    await vi.waitFor(
      () => {
        expect(generateInjectionScriptMock).toHaveBeenCalledOnce()
      },
      { timeout: 1000 },
    )

    const lastCall = generateInjectionScriptMock.mock.calls.at(-1)
    expect(lastCall).toBeDefined()

    const actions = (lastCall?.[0] ?? []) as InjectionAction[]
    expect(actions).toHaveLength(2)

    const fillAction = actions[0]
    expect(fillAction).toBeDefined()
    if (!fillAction || fillAction.type !== 'fill') {
      throw new Error('Expected fill action as first action')
    }

    expect(fillAction.content).toBe('Please explain the following:\n\nWhy is the sky blue?')
    expect(fillAction.selector).toContain('#prompt-textarea')

    const clickAction = actions[1]
    expect(clickAction).toBeDefined()
    if (!clickAction || clickAction.type !== 'click') {
      throw new Error('Expected click action as second action')
    }

    expect(clickAction.selector).toContain('button[data-testid="send-button"]')

    expect(invokeMock).toHaveBeenCalledWith('run_selection_injection', {
      requestId: 42,
      payload: {
        id: 'ai-chat-chatgpt',
        script: 'generated-script',
      },
      timeoutMs: SELECTION_RESULT_WINDOW.INJECTION_TIMEOUT_MS,
    })
    expect(appStateMock.setError).not.toHaveBeenCalled()
  })

  it('当没有可用的 AI 平台时提示用户启用平台', async () => {
    platformsStoreMock.getPlatformById.mockReturnValue(null)

    await selectionActions.executeExplanation('Need explanation', aiPlatform.id)

    expect(appStateMock.switchToChatView).not.toHaveBeenCalled()
    expect(generateInjectionScriptMock).not.toHaveBeenCalled()
    expect(appStateMock.setError).toHaveBeenCalledWith('errors.selectionToolbar.noAiPlatform')
  })

  it('忽略不支持划词的 AI 平台并回退到可用平台', async () => {
    const toolbarDisabledPlatform: AIPlatform = {
      ...aiPlatform,
      id: 'claude',
      name: 'Claude',
      selectionToolbarAvailable: false,
      sortOrder: 1,
    }

    const fallbackPlatform: AIPlatform = {
      ...aiPlatform,
      id: 'copilot',
      name: 'Copilot',
      selectionToolbarAvailable: true,
      sortOrder: 2,
    }

    configStoreMock.config.selectionToolbarDefaultPlatformId = toolbarDisabledPlatform.id
    configStoreMock.config.lastUsedPlatform = null
    configStoreMock.config.defaultPlatform = fallbackPlatform.id

    vi.doMock('$lib/utils/storage', () => ({
      getConfig: async () => ({ ...configStoreMock.config, selectionToolbarUseFloatingWindow: false }),
      getAIPlatforms: async () => [toolbarDisabledPlatform, fallbackPlatform],
    }))
    try {
      const { requestExplanation } = await import('$lib/utils/selection-bridge')
      await requestExplanation('Test toolbar filtering')
      expect(invokeMock).toHaveBeenCalledExactlyOnceWith('open_platform_in_main_window', {
        platformId: fallbackPlatform.id,
        platformType: 'ai',
        action: 'explain',
        text: 'Test toolbar filtering',
      })
    }
    finally {
      vi.doUnmock('$lib/utils/storage')
    }
  })

  it('拒绝已停用的目标平台，不在主窗口重新选择平台', async () => {
    platformsStoreMock.getPlatformById.mockReturnValueOnce({ ...aiPlatform, enabled: false })
    await selectionActions.executeExplanation('Explain this', aiPlatform.id)
    expect(appStateMock.setError).toHaveBeenCalledWith('errors.selectionToolbar.noAiPlatform')
    expect(appStateMock.switchToChatView).not.toHaveBeenCalled()
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('aI 注入失败时会反馈错误', async () => {
    invokeMock
      .mockResolvedValueOnce(true) // wait_child_webview_ready
      .mockResolvedValueOnce(42) // allocate_selection_request_id
      .mockResolvedValueOnce({ success: false, error: 'SUBMISSION_NOT_CONFIRMED' })

    // 执行解释（现在是异步的，立即返回）
    await selectionActions.executeExplanation('Explain this', aiPlatform.id)

    // 等待异步错误处理完成
    await vi.waitFor(
      () => {
        expect(appStateMock.setError).toHaveBeenCalledWith(
          'errors.selectionToolbar.explanationFailed',
        )
      },
      { timeout: 1000 },
    )
  })
})
