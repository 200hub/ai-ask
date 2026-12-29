<script lang='ts'>
  import type { UnlistenFn } from '@tauri-apps/api/event'
  import type { ThemeMode } from 'ai-ask-shared/appearance'
  import SelectionResultPage from '$lib/components/pages/SelectionResultPage.svelte'
  import { logger } from '$lib/utils/logger'
  import { getConfig } from '$lib/utils/storage'
  import { listen } from '@tauri-apps/api/event'
  import { applyAppearance as setAppearance } from 'ai-ask-shared/appearance'
  /**
   * Toolbar Result Route Page
   *
   * 独立的浮动结果窗口路由页面，用于显示翻译/解释结果
   */
  import { onMount } from 'svelte'

  let isDarkMode = $state<boolean>(false)
  let currentTheme = $state<ThemeMode>('system')
  let unlistenTheme: UnlistenFn | null = null
  let mediaQuery: ReturnType<typeof window.matchMedia> | null = null

  function applyTheme(theme: ThemeMode): void {
    currentTheme = theme
    isDarkMode = setAppearance(theme, mediaQuery?.matches)
  }

  async function loadThemeFromStore(): Promise<void> {
    try {
      const config = await getConfig()
      applyTheme(config.theme)
    }
    catch (error) {
      logger.error('Failed to load config in toolbar result window', error)
    }
  }

  onMount(() => {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')

    const handleSystemThemeChange = () => {
      if (currentTheme === 'system') {
        applyTheme('system')
      }
    }

    mediaQuery.addEventListener('change', handleSystemThemeChange)

    void (async () => {
      await loadThemeFromStore()

      try {
        unlistenTheme = await listen<{ theme?: ThemeMode }>('theme-changed', async (event) => {
          const theme = event.payload?.theme
          if (theme) {
            applyTheme(theme)
          }
          else {
            await loadThemeFromStore()
          }
        })
      }
      catch (error) {
        logger.error('Failed to listen for theme changes in toolbar result window', error)
      }
    })()

    return () => {
      unlistenTheme?.()
      mediaQuery?.removeEventListener('change', handleSystemThemeChange)
    }
  })
</script>

<svelte:head>
  <title>Selection Result</title>
</svelte:head>

<div class='result-page' class:dark={isDarkMode}>
  <SelectionResultPage />
</div>

<style>
  .result-page {
    width: 100vw;
    height: 100vh;
    display: flex;
    flex-direction: column;
    background: var(--bg-primary);
    padding: 0;
    margin: 0;
    overflow: hidden;
  }

  :global(body) {
    overflow: hidden;
  }
</style>
