import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version?: string }
const APP_VERSION = pkg.version ?? '0.0.0'

function resolveBuildId(): string {
  const envSha = (process.env.MONET_BUILD_SHA || process.env.GITHUB_SHA || '').trim()
  if (envSha) return envSha.slice(0, 7)
  const hash = createHash('sha256')
  hash.update(APP_VERSION)
  for (const rel of ['./index.html', './public/manifest.webmanifest', './public/sw.js', './public/icon.svg']) {
    const filePath = fileURLToPath(new URL(rel, import.meta.url))
    if (existsSync(filePath)) hash.update(readFileSync(filePath))
  }
  return hash.digest('hex').slice(0, 7)
}

const BUILD_ID = resolveBuildId()

const STAMP_FILES = [
  'index.html',
  'manifest.webmanifest',
  'icon.svg',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'apple-touch-icon.png',
  'badge-96.png',
]

/**
 * Stamps a deterministic build hash into dist/sw.js so every deployment that changes built assets,
 * icons, or the manifest installs a fresh service worker, precaches new lazy chunks/WASM, and
 * evicts prior shell caches.
 */
function stampServiceWorker(): Plugin {
  let outDir = 'dist'
  return {
    name: 'monet-stamp-sw',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const swPath = resolve(outDir, 'sw.js')
      if (!existsSync(swPath)) return
      const hash = createHash('sha256')
      for (const file of STAMP_FILES) {
        const full = resolve(outDir, file)
        if (existsSync(full)) hash.update(readFileSync(full))
      }
      const assetsDir = resolve(outDir, 'assets')
      if (existsSync(assetsDir)) {
        for (const name of readdirSync(assetsDir).sort()) hash.update(name)
      }
      const stamp = hash.digest('hex').slice(0, 12)
      const source = readFileSync(swPath, 'utf8')
      writeFileSync(swPath, source.replace('monet-shell-__BUILD_HASH__', `monet-shell-${stamp}`))
    },
  }
}

// The browser only talks to this origin. /api is proxied to the API, so the refresh cookie
// (SameSite=Strict) and the Origin check of the API work without CORS (plan section 21).
export default defineConfig({
  plugins: [vue(), stampServiceWorker()],
  define: {
    __MONET_APP_VERSION__: JSON.stringify(APP_VERSION),
    __MONET_BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 18480,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:18481', ws: true },
    },
  },
})
