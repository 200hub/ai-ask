import { writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { loadGateway } from './gateway.mjs'

async function buildApp() {
  const here = dirname(fileURLToPath(import.meta.url))
  const [output, mode, pid, sites] = process.argv.slice(2)
  const cache = resolve(output, '../../../gateway')
  const parsers = await loadGateway(cache)
  await build({
    root: here,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    resolve: { alias: { '$lib': resolve(here, '../../src/lib'), 'tfg-sse': resolve(cache, 'src/openai/sse.ts'), 'tfg-providers': resolve(cache, 'src/providers') } },
    define: { 'globalThis.__TRIAL__': JSON.stringify({ mode, pid: Number(pid), sites: sites.split(','), parsers }) },
    build: {
      outDir: output,
      emptyOutDir: false,
      minify: false,
      lib: { entry: resolve(here, 'client.mjs'), name: 'WebViewTrial', formats: ['iife'], fileName: () => 'trial.js' },
    },
  })
  await writeFile(resolve(output, 'index.html'), '<!doctype html><meta charset="utf-8"><script src="./trial.js" defer></script>')
}
buildApp().catch((error) => {
  process.stderr.write(String(error))
  process.exitCode = 1
})
