import { fileURLToPath } from 'node:url'
import { core } from '@h-ai/core'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'
import { isSupabasePublishableKey } from '../src/supabase-config.ts'

export default defineConfig(({ mode }) => {
  const env = core.config.loadEnvFiles({ mode, envDir: fileURLToPath(new URL('../../../', import.meta.url)) })
  if (!env.success)
    throw new Error('Cannot load public recovery settings')
  const { PUBLIC_SUPABASE_URL: project, PUBLIC_SUPABASE_KEY: key } = env.data
  if (!project || !key || !isSupabasePublishableKey(key))
    throw new Error('A Supabase project and publishable key are required')
  const url = new URL(project)
  if (url.origin !== project || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))))
    throw new Error('Invalid Supabase project origin')
  return {
    root: fileURLToPath(new URL('./', import.meta.url)),
    base: './',
    envDir: false,
    publicDir: false,
    plugins: [
      svelte(),
      { name: 'recovery-connect-policy', transformIndexHtml: html => html.replace('RECOVERY_ORIGIN', url.origin) },
    ],
    define: {
      'import.meta.env.PUBLIC_SUPABASE_URL': JSON.stringify(url.origin),
      'import.meta.env.PUBLIC_SUPABASE_RECOVERY_EMAIL': JSON.stringify(env.data.PUBLIC_SUPABASE_RECOVERY_EMAIL ?? ''),
      'import.meta.env.PUBLIC_SUPABASE_KEY': JSON.stringify(key),
    },
    build: { outDir: '../dist/pages/reset-password', emptyOutDir: true },
  }
})
