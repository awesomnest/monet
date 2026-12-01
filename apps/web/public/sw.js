/*
 * MONET service worker (EPIC-004, #89). It only keeps the app itself (the built, fingerprinted files and
 * the start page) so the app opens quickly and the shell loads without a network.
 *
 * At install it saves the start page and every built file the page needs, found by reading the start page
 * and then the files it references (a build has hashed names, so there is no fixed list). A fresh visit
 * that goes offline right after therefore still opens the app, not a blank page.
 *
 * Upgrades wait cleanly until the client posts { type: 'SKIP_WAITING' } so an open form or receipt scan
 * is never interrupted mid-session.
 *
 * It NEVER handles /api/ (login, refresh, receipts, everything with personal data): those requests go
 * straight to the network and nothing from them is stored. The only POST it intercepts is the local
 * Web Share Target (/share-target), which temporarily stashes the shared photo in a single-use local
 * handoff cache and redirects to /upload?shared=1 where the app consumes and deletes it immediately.
 */
const VERSION = 'monet-shell-__BUILD_HASH__'
const SHARE_CACHE = 'monet-share-handoff'
const SHARE_META_URL = '/__monet-share__/meta.json'
const MAX_SHARED_FILES = 20
const MAX_SHARED_FILE_BYTES = 15 * 1024 * 1024
const SHELL = [
  '/',
  '/theme-init.js',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/badge-96.png',
  '/icon.svg',
]

const ASSET_REF = /\/?assets\/[A-Za-z0-9_.-]+\.(?:js|css|wasm|woff2?|png|svg|webp)/g
/** Upper bound for the crawl, so a strange page cannot make the install download without end. */
const MAX_ASSETS = 300

/** The /assets/... paths a page or script mentions (build output uses relative or root paths). */
function assetPaths(text) {
  return [...new Set((text.match(ASSET_REF) ?? []).map((p) => (p.startsWith('/') ? p : `/${p}`)))]
}

/** Saves the shell, then follows the built files it references, including lazily loaded route chunks. */
async function precache(cache) {
  await cache.addAll(SHELL)
  const page = await cache.match('/')
  const seen = new Set()
  const queue = assetPaths(await page.text())
  while (queue.length > 0 && seen.size < MAX_ASSETS) {
    const path = queue.shift()
    if (seen.has(path)) continue
    seen.add(path)
    const res = await fetch(path, { cache: 'reload' })
    if (!res.ok) throw new Error('precache failed')
    await cache.put(path, res.clone())
    if (/\.(?:js|css)$/.test(path)) for (const next of assetPaths(await res.text())) queue.push(next)
  }
}

/** Handles Android/desktop Web Share Target POST locally and redirects to /upload?shared=1. */
async function handleShareTarget(request) {
  try {
    const formData = await request.formData()
    const rawFiles = formData.getAll('receipt')
    const title = typeof formData.get('title') === 'string' ? formData.get('title') : ''
    const text = typeof formData.get('text') === 'string' ? formData.get('text') : ''
    const url = typeof formData.get('url') === 'string' ? formData.get('url') : ''

    await caches.delete(SHARE_CACHE)
    const cache = await caches.open(SHARE_CACHE)
    const files = []
    for (const item of rawFiles) {
      if (files.length >= MAX_SHARED_FILES) break
      if (!item || typeof item === 'string' || typeof item.arrayBuffer !== 'function') continue
      if (typeof item.size === 'number' && (item.size <= 0 || item.size > MAX_SHARED_FILE_BYTES)) continue
      const key = `/__monet-share__/file-${files.length}`
      const type = typeof item.type === 'string' && item.type ? item.type : 'application/octet-stream'
      const name = typeof item.name === 'string' && item.name ? item.name : `shared-receipt-${files.length + 1}.jpg`
      const bytes = await item.arrayBuffer()
      await cache.put(key, new Response(bytes, { headers: { 'Content-Type': type } }))
      files.push({ key, name, type })
    }

    if (files.length > 0 || text.trim() || url.trim() || title.trim()) {
      const meta = { files, title, text, url, createdAt: Date.now() }
      await cache.put(
        SHARE_META_URL,
        new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }),
      )
      return Response.redirect(new URL('/upload?shared=1', self.location.origin), 303)
    }
    await caches.delete(SHARE_CACHE)
  } catch {
    await caches.delete(SHARE_CACHE).catch(() => undefined)
  }
  return Response.redirect(new URL('/upload', self.location.origin), 303)
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then(precache))
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void self.skipWaiting()
  }
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('monet-shell-') && n !== VERSION).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  )
})

/** What to do with a request: 'network' (not touched), 'share' (Web Share Target), 'shell' (navigation) or 'asset' (static file). */
function route(request, ownOrigin) {
  const url = new URL(request.url)
  if (url.origin !== ownOrigin) return 'network'
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return 'network'
  if (request.method === 'POST' && url.pathname === '/share-target') return 'share'
  if (request.method !== 'GET') return 'network'
  if (request.mode === 'navigate') return 'shell'
  if (url.pathname.startsWith('/assets/') || SHELL.includes(url.pathname)) return 'asset'
  return 'network'
}

self.addEventListener('fetch', (event) => {
  const kind = route(event.request, self.location.origin)
  if (kind === 'network') return

  if (kind === 'share') {
    event.respondWith(handleShareTarget(event.request))
    return
  }

  if (kind === 'shell') {
    // Online: always the fresh start page. Offline: the one that was saved.
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone()
            void caches.open(VERSION).then((cache) => cache.put('/', copy))
          }
          return res
        })
        .catch(() => caches.match('/').then((hit) => hit ?? Response.error())),
    )
    return
  }

  // Fingerprinted files never change under the same name, so the saved copy is always right.
  event.respondWith(
    caches.match(event.request).then(
      (hit) =>
        hit ??
        fetch(event.request).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone()
            void caches.open(VERSION).then((cache) => cache.put(event.request, copy))
          }
          return res
        }),
    ),
  )
})

/** Only allows same-origin relative paths so push payloads can never redirect outside MONET. */
function safeNotificationUrl(raw) {
  if (typeof raw !== 'string') return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/'
  return trimmed
}

self.addEventListener('push', (event) => {
  let data = { title: 'MONET', body: '', url: '/', tag: 'monet-notification', badgeCount: undefined }
  if (event.data) {
    try {
      const parsed = event.data.json()
      if (parsed && typeof parsed === 'object') {
        data = {
          title: typeof parsed.title === 'string' && parsed.title ? parsed.title : 'MONET',
          body: typeof parsed.body === 'string' ? parsed.body : '',
          url: safeNotificationUrl(parsed.url),
          tag: typeof parsed.tag === 'string' && parsed.tag ? parsed.tag : 'monet-notification',
          badgeCount: typeof parsed.badgeCount === 'number' ? parsed.badgeCount : undefined,
        }
      }
    } catch {
      const text = typeof event.data.text === 'function' ? event.data.text() : ''
      if (text) data.body = text
    }
  }

  const tasks = [
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      tag: data.tag,
      data: { url: data.url },
    }),
  ]
  if (typeof data.badgeCount === 'number' && data.badgeCount > 0 && self.navigator && typeof self.navigator.setAppBadge === 'function') {
    tasks.push(self.navigator.setAppBadge(data.badgeCount).catch(() => undefined))
  }
  event.waitUntil(Promise.all(tasks))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const relative = safeNotificationUrl(event.notification.data && event.notification.data.url)
  const targetUrl = new URL(relative, self.location.origin).href

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url && client.url.startsWith(self.location.origin)) {
          const focusPromise = typeof client.focus === 'function' ? client.focus() : Promise.resolve(client)
          if (typeof client.navigate === 'function' && client.url !== targetUrl) {
            return client.navigate(targetUrl).then(() => focusPromise).catch(() => focusPromise)
          }
          return focusPromise
        }
      }
      if (typeof self.clients.openWindow === 'function') {
        return self.clients.openWindow(targetUrl)
      }
      return undefined
    }),
  )
})

// Used by the tests. The browser ignores it.
if (typeof module !== 'undefined') {
  module.exports = {
    route,
    VERSION,
    SHELL,
    SHARE_CACHE,
    SHARE_META_URL,
    assetPaths,
    precache,
    handleShareTarget,
    safeNotificationUrl,
  }
}
