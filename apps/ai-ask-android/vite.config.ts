import { fileURLToPath } from 'node:url'
import { core } from '@h-ai/core'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { isSupabasePublishableKey } from 'ai-ask-shared/supabase-config'
import { defineConfig } from 'vitest/config'

const root = fileURLToPath(new URL('../../', import.meta.url))
const publicKeys = ['PUBLIC_API_BASE', 'PUBLIC_SUPABASE_URL', 'PUBLIC_SUPABASE_KEY', 'PUBLIC_SUPABASE_RECOVERY_EMAIL']

export default defineConfig(({ mode }) => {
  const loaded = core.config.loadEnvFiles({ mode, envDir: root })
  if (!loaded.success)
    throw new Error(loaded.error.message)
  const supabaseKey = loaded.data.PUBLIC_SUPABASE_KEY
  if (supabaseKey && !isSupabasePublishableKey(supabaseKey))
    throw new Error('PUBLIC_SUPABASE_KEY must be a Supabase publishable or anon key')
  const define = Object.fromEntries(publicKeys.flatMap((key) => {
    const value = loaded.data[key]
    return value !== undefined ? [[`import.meta.env.${key}`, JSON.stringify(value)]] : []
  }))
  return {
    base: './',
    envDir: false,
    define,
    plugins: [svelte()],
    test: {
      // 将 Hai 原生适配器交给 Vitest 转换，以便测试替换 Capacitor 桥接模块。
      server: { deps: { inline: ['@h-ai/capacitor'] } },
    },
    resolve: {
      alias: { $lib: fileURLToPath(new URL('./src/lib', import.meta.url)) },
    },
    server: {
      host: '127.0.0.1',
      port: 1430,
      strictPort: true,
      watch: { ignored: ['**/android/**'] },
    },
  }
})
