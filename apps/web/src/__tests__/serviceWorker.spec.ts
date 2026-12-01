import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// Vitest runs in the apps/web folder.
const publicDir = resolve(process.cwd(), 'public')
const path = resolve(publicDir, 'sw.js')
const source = readFileSync(path, 'utf8')

interface FakeCache {
  addAll: (urls: string[]) => Promise<void>
  match: (url: string) => Promise<Response | undefined>
  put: (url: string, res: Response) => Promise<void>
}
type Route = (r: { method: string; url: string; mode?: string }, origin: string) => 'network' | 'share' | 'shell' | 'asset'
interface SwExports {
  route: Route
  VERSION: string
  SHELL: string[]
  SHARE_CACHE: string
  SHARE_META_URL: string
  assetPaths: (t: string) => string[]
  precache: (c: FakeCache) => Promise<void>
  handleShareTarget: (req: Request) => Promise<Response>
  safeNotificationUrl: (raw: unknown) => string
}

function createFakeCacheStorage() {
  const buckets = new Map<string, Map<string, Response>>()
  const storage = {
    open: async (name: string) => {
      if (!buckets.has(name)) buckets.set(name, new Map())
      const map = buckets.get(name)!
      return {
        addAll: async (urls: string[]) => {
          for (const u of urls) map.set(u, new Response(files.get(u) ?? ''))
        },
        match: async (u: string) => map.get(u)?.clone(),
        put: async (u: string, res: Response) => {
          map.set(u, res)
        },
      }
    },
    keys: async () => [...buckets.keys()],
    delete: async (name: string) => buckets.delete(name),
  }
  return { buckets, storage }
}

const files = new Map<string, string>()
const fetched: string[] = []
const fakeFetch = async (target: string) => {
  fetched.push(target)
  const body = files.get(target)
  return body === undefined ? new Response('', { status: 404 }) : new Response(body, { status: 200 })
}

function loadWorker(overrides?: {
  caches?: unknown
  skipWaiting?: () => void
  clients?: unknown
  registration?: unknown
  navigator?: unknown
}) {
  const listeners = new Map<string, (event: unknown) => void>()
  const skipWaiting = overrides?.skipWaiting ?? vi.fn<() => void>()
  const scope = {
    addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
    location: { origin: 'https://monet.example.ts.net' },
    clients: overrides?.clients ?? { claim: async () => undefined },
    registration: overrides?.registration ?? { showNotification: vi.fn<() => Promise<void>>(async () => undefined) },
    navigator: overrides?.navigator ?? {},
    skipWaiting,
  }
  const mod = { exports: {} as SwExports }
  const { storage, buckets } = createFakeCacheStorage()
  new Function('self', 'module', 'caches', 'fetch', 'Response', source)(
    scope,
    mod,
    overrides?.caches ?? storage,
    fakeFetch,
    Response,
  )
  return { exports: mod.exports, listeners, skipWaiting, storage, buckets }
}

const { exports: sw } = loadWorker()
const { route, VERSION, SHELL, SHARE_CACHE, SHARE_META_URL, assetPaths, precache, safeNotificationUrl } = sw

const ORIGIN = 'https://monet.example.ts.net'
const get = (p: string, mode = 'cors') => route({ method: 'GET', url: `${ORIGIN}${p}`, mode }, ORIGIN)

describe('service worker routing', () => {
  it('never handles the API, so login, refresh and receipts always go to the network', () => {
    for (const p of ['/api/v1/auth/login', '/api/v1/auth/refresh', '/api/v1/receipts', '/api/v1/receipts/image', '/api', '/api/']) {
      expect(get(p)).toBe('network')
      expect(get(p, 'navigate')).toBe('network')
      expect(route({ method: 'POST', url: `${ORIGIN}${p}` }, ORIGIN)).toBe('network')
    }
  })

  it('routes same-origin POST /share-target locally and leaves other non-GET or cross-origin requests alone', () => {
    expect(route({ method: 'POST', url: `${ORIGIN}/share-target` }, ORIGIN)).toBe('share')
    expect(route({ method: 'GET', url: `${ORIGIN}/share-target` }, ORIGIN)).toBe('network')
    expect(route({ method: 'POST', url: 'https://other.example/share-target' }, ORIGIN)).toBe('network')
    expect(route({ method: 'POST', url: `${ORIGIN}/assets/a.js` }, ORIGIN)).toBe('network')
    expect(route({ method: 'PUT', url: `${ORIGIN}/` }, ORIGIN)).toBe('network')
    expect(route({ method: 'GET', url: 'https://other.example/assets/a.js' }, ORIGIN)).toBe('network')
  })

  it('serves page navigations and the built files', () => {
    expect(get('/', 'navigate')).toBe('shell')
    expect(get('/upload', 'navigate')).toBe('shell')
    expect(get('/assets/index-abc123.js')).toBe('asset')
    expect(get('/assets/zxing_reader-CLNBINTx.wasm')).toBe('asset')
    expect(get('/manifest.webmanifest')).toBe('asset')
    expect(get('/apple-touch-icon.png')).toBe('asset')
    expect(get('/badge-96.png')).toBe('asset')
  })

  it('leaves unknown files alone', () => {
    expect(get('/something-else.json')).toBe('network')
  })

  it('caches no API path in the shell list and has no cache write for the API or secrets', () => {
    expect(SHELL.some((p) => p.startsWith('/api'))).toBe(false)
    expect(source).not.toMatch(/localStorage|indexedDB|Authorization|cookie/i)
  })
})

describe('service worker precache (#89)', () => {
  const fakeCache = () => {
    const store = new Map<string, string>()
    const cache: FakeCache = {
      addAll: async (urls) => {
        for (const u of urls) store.set(u, files.get(u) ?? '')
      },
      match: async (u) => (store.has(u) ? new Response(store.get(u)) : undefined),
      put: async (u, res) => {
        store.set(u, await res.text())
      },
    }
    return { cache, store }
  }

  it('finds built files in a page or a script, with root or relative paths', () => {
    const text = '<script src="/assets/index-abc.js"></script><link href="/assets/index-abc.css"> import("./assets/Receipts-9x.js") "assets/zxing_reader-1.wasm"'
    expect(assetPaths(text).sort()).toEqual(['/assets/Receipts-9x.js', '/assets/index-abc.css', '/assets/index-abc.js', '/assets/zxing_reader-1.wasm'])
    expect(assetPaths('nothing here')).toEqual([])
  })

  it('saves the page, its files and the lazy chunks that those files name', async () => {
    files.clear()
    fetched.length = 0
    files.set('/', '<script type="module" src="/assets/index-abc.js"></script><link rel="stylesheet" href="/assets/index-abc.css">')
    files.set('/theme-init.js', '(() => {})()')
    files.set('/manifest.webmanifest', '{}')
    files.set('/icon-192.png', 'png')
    files.set('/icon-512.png', 'png512')
    files.set('/icon-maskable-512.png', 'pngmask')
    files.set('/apple-touch-icon.png', 'apple')
    files.set('/badge-96.png', 'badge')
    files.set('/icon.svg', '<svg/>')
    files.set('/assets/index-abc.js', 'const deps=["assets/Receipts-9x.js","assets/Inbox-2y.js"]')
    files.set('/assets/index-abc.css', 'body{}')
    files.set('/assets/Receipts-9x.js', 'import "./assets/shared-1.js"; "assets/zxing_reader-1.wasm"')
    files.set('/assets/Inbox-2y.js', '')
    files.set('/assets/shared-1.js', '')
    files.set('/assets/zxing_reader-1.wasm', 'wasm')
    const { cache, store } = fakeCache()

    await precache(cache)

    expect([...store.keys()].sort()).toEqual(
      [
        '/', '/theme-init.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png',
        '/apple-touch-icon.png', '/badge-96.png', '/icon.svg',
        '/assets/index-abc.js', '/assets/index-abc.css', '/assets/Receipts-9x.js', '/assets/Inbox-2y.js',
        '/assets/shared-1.js', '/assets/zxing_reader-1.wasm',
      ].sort(),
    )
    expect(fetched.every((p) => p.startsWith('/assets/'))).toBe(true)
  })

  it('fails the install, so it is retried, when a built file cannot be fetched', async () => {
    files.clear()
    files.set('/', '<script src="/assets/gone.js"></script>')
    const { cache } = fakeCache()
    await expect(precache(cache)).rejects.toThrow('precache failed')
  })
})

describe('service worker lifecycle & controlled updates', () => {
  it('waits during install until explicitly told SKIP_WAITING via postMessage', async () => {
    files.clear()
    files.set('/', '<html></html>')
    const skipWaiting = vi.fn<() => void>()
    const { listeners } = loadWorker({ skipWaiting })

    let installDone!: Promise<unknown>
    listeners.get('install')!({ waitUntil: (p: Promise<unknown>) => { installDone = p } })
    await installDone
    expect(skipWaiting).not.toHaveBeenCalled()

    listeners.get('message')!({ data: { type: 'OTHER' } })
    expect(skipWaiting).not.toHaveBeenCalled()

    listeners.get('message')!({ data: { type: 'SKIP_WAITING' } })
    expect(skipWaiting).toHaveBeenCalledTimes(1)
  })

  it('removes previous MONET shells after activation and preserves other caches including share handoff', async () => {
    const deleted: string[] = []
    const cacheStorage = {
      keys: async () => ['unrelated-cache', SHARE_CACHE, 'monet-shell-v3', 'monet-shell-v4', VERSION],
      delete: async (name: string) => { deleted.push(name) },
    }
    const { listeners } = loadWorker({ caches: cacheStorage })
    const activation = new Promise<unknown>((resolve) =>
      (listeners.get('activate') as (e: { waitUntil: (p: Promise<unknown>) => void }) => void)({ waitUntil: resolve }),
    )
    await activation
    expect(deleted).toEqual(['monet-shell-v3', 'monet-shell-v4'])
  })
})

describe('service worker Web Share Target handoff', () => {
  it('stashes shared receipt image files locally and redirects 303 to /upload?shared=1', async () => {
    const { exports: worker, buckets } = loadWorker()
    const blob = await new Response('img-bytes', { headers: { 'Content-Type': 'image/jpeg' } }).blob()
    const receiptFile = Object.assign(blob, { name: 'receipt.jpg' })
    const form = {
      getAll: (key: string) => (key === 'receipt' ? [receiptFile] : []),
      get: () => null,
    }
    const req = { formData: async () => form } as unknown as Request

    const res = await worker.handleShareTarget(req)
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`${ORIGIN}/upload?shared=1`)

    const bucket = buckets.get(SHARE_CACHE)
    expect(bucket).toBeDefined()
    const meta = await bucket!.get(SHARE_META_URL)!.json() as { files: Array<{ key: string; name: string; type: string }> }
    expect(meta.files).toEqual([{ key: '/__monet-share__/file-0', name: 'receipt.jpg', type: 'image/jpeg' }])
    expect(await bucket!.get('/__monet-share__/file-0')!.text()).toBe('img-bytes')
  })

  it('stashes shared text when no image file is included', async () => {
    const { exports: worker, buckets } = loadWorker()
    const form = new FormData()
    form.append('text', 'O-1234567890ABCDEF1234567890ABCDEF')
    const req = { formData: async () => form } as unknown as Request

    const res = await worker.handleShareTarget(req)
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`${ORIGIN}/upload?shared=1`)

    const meta = await buckets.get(SHARE_CACHE)!.get(SHARE_META_URL)!.json() as { files: unknown[]; text: string }
    expect(meta.files).toEqual([])
    expect(meta.text).toBe('O-1234567890ABCDEF1234567890ABCDEF')
  })

  it('redirects cleanly to /upload and leaves no cache when share payload is empty or invalid', async () => {
    const { exports: worker, buckets } = loadWorker()
    const emptyReq = { formData: async () => new FormData() } as unknown as Request
    const res1 = await worker.handleShareTarget(emptyReq)
    expect(res1.status).toBe(303)
    expect(res1.headers.get('location')).toBe(`${ORIGIN}/upload`)
    expect(buckets.has(SHARE_CACHE)).toBe(false)

    const badReq = { formData: async () => Promise.reject(new Error('bad form')) } as unknown as Request
    const res2 = await worker.handleShareTarget(badReq)
    expect(res2.status).toBe(303)
    expect(res2.headers.get('location')).toBe(`${ORIGIN}/upload`)
    expect(buckets.has(SHARE_CACHE)).toBe(false)
  })
})

describe('PWA manifest and static shell assets integrity', () => {
  it('references only icon files that exist in public/ and configures share_target + standalone display', () => {
    const manifest = JSON.parse(readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8')) as {
      display: string
      icons: Array<{ src: string }>
      shortcuts: Array<{ url: string; icons?: Array<{ src: string }> }>
      share_target: { action: string; method: string; enctype: string }
    }
    expect(manifest.display).toBe('standalone')
    expect(manifest.share_target).toMatchObject({
      action: '/share-target',
      method: 'POST',
      enctype: 'multipart/form-data',
    })
    for (const icon of manifest.icons) {
      expect(existsSync(resolve(publicDir, icon.src.replace(/^\//, '')))).toBe(true)
    }
    for (const shortcut of manifest.shortcuts) {
      for (const icon of shortcut.icons ?? []) {
        expect(existsSync(resolve(publicDir, icon.src.replace(/^\//, '')))).toBe(true)
      }
    }
    for (const shellPath of SHELL) {
      if (shellPath === '/') continue
      expect(existsSync(resolve(publicDir, shellPath.replace(/^\//, '')))).toBe(true)
    }
  })

  it('renders an inline theme-aware launch splash screen in index.html', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
    expect(html).toContain('id="monet-boot-splash"')
    expect(html).toContain('apple-touch-icon.png')
    expect(html).toContain('apple-mobile-web-app-title')
    expect(html).toContain('manifest.webmanifest')
  })
})

describe('service worker Web Push & notificationclick', () => {
  it('only allows same-origin relative URLs in safeNotificationUrl', () => {
    expect(safeNotificationUrl('/budgets')).toBe('/budgets')
    expect(safeNotificationUrl('  /shopping-lists?tab=active  ')).toBe('/shopping-lists?tab=active')
    expect(safeNotificationUrl('https://evil.example/phish')).toBe('/')
    expect(safeNotificationUrl('//evil.example/phish')).toBe('/')
    expect(safeNotificationUrl('javascript:alert(1)')).toBe('/')
    expect(safeNotificationUrl(null)).toBe('/')
  })

  it('displays a notification with icon/badge and updates the app badge on push events', async () => {
    const showNotification = vi.fn<(title: string, options: Record<string, unknown>) => Promise<void>>(async () => undefined)
    const setAppBadge = vi.fn<(count: number) => Promise<void>>(async () => undefined)
    const { listeners } = loadWorker({
      registration: { showNotification },
      navigator: { setAppBadge },
    })

    let done!: Promise<unknown>
    listeners.get('push')!({
      data: {
        json: () => ({
          title: 'MONET · Budget warning',
          body: 'One of your budgets is approaching its limit.',
          url: '/budgets',
          tag: 'monet-budget-80',
          badgeCount: 3,
        }),
      },
      waitUntil: (p: Promise<unknown>) => { done = p },
    })
    await done

    expect(showNotification).toHaveBeenCalledWith('MONET · Budget warning', {
      body: 'One of your budgets is approaching its limit.',
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      tag: 'monet-budget-80',
      data: { url: '/budgets' },
    })
    expect(setAppBadge).toHaveBeenCalledWith(3)
  })

  it('falls back cleanly when a push payload is malformed JSON or uses an external URL', async () => {
    const showNotification = vi.fn<(title: string, options: Record<string, unknown>) => Promise<void>>(async () => undefined)
    const { listeners } = loadWorker({ registration: { showNotification } })

    let done1!: Promise<unknown>
    listeners.get('push')!({
      data: {
        json: () => { throw new Error('bad json') },
        text: () => 'Plain fallback body',
      },
      waitUntil: (p: Promise<unknown>) => { done1 = p },
    })
    await done1
    expect(showNotification).toHaveBeenLastCalledWith('MONET', expect.objectContaining({
      body: 'Plain fallback body',
      data: { url: '/' },
    }))

    let done2!: Promise<unknown>
    listeners.get('push')!({
      data: {
        json: () => ({ title: 'Alert', body: 'Body', url: 'https://evil.example/steal' }),
      },
      waitUntil: (p: Promise<unknown>) => { done2 = p },
    })
    await done2
    expect(showNotification).toHaveBeenLastCalledWith('Alert', expect.objectContaining({
      data: { url: '/' },
    }))
  })

  it('focuses and navigates an existing MONET window on notificationclick, or opens a new window', async () => {
    const close = vi.fn<() => void>()
    const focus = vi.fn<() => Promise<unknown>>(async () => undefined)
    const navigate = vi.fn<(url: string) => Promise<unknown>>(async () => undefined)
    const openWindow = vi.fn<(url: string) => Promise<unknown>>(async () => undefined)

    const existingClient = { url: `${ORIGIN}/home`, focus, navigate }
    const { listeners } = loadWorker({
      clients: {
        matchAll: async () => [existingClient],
        openWindow,
      },
    })

    let doneExisting!: Promise<unknown>
    listeners.get('notificationclick')!({
      notification: { close, data: { url: '/shopping-lists' } },
      waitUntil: (p: Promise<unknown>) => { doneExisting = p },
    })
    await doneExisting

    expect(close).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith(`${ORIGIN}/shopping-lists`)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(openWindow).not.toHaveBeenCalled()

    // When no existing window is open, openWindow is used with a safe same-origin URL.
    const { listeners: listenersEmpty } = loadWorker({
      clients: {
        matchAll: async () => [],
        openWindow,
      },
    })
    let doneNew!: Promise<unknown>
    listenersEmpty.get('notificationclick')!({
      notification: { close, data: { url: 'https://evil.example/nope' } },
      waitUntil: (p: Promise<unknown>) => { doneNew = p },
    })
    await doneNew
    expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/`)
  })
})

