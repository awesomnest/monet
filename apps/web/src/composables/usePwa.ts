import { computed, readonly, ref } from 'vue'

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[]
  prompt(): Promise<void>
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>
}

export type UpdateCheckStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'update-available'
  | 'offline'
  | 'unsupported'

const RESUME_CHECK_THROTTLE_MS = 5 * 60 * 1000
const PERIODIC_CHECK_MS = 60 * 60 * 1000
const INSTALL_WAIT_TIMEOUT_MS = 4_000
const RELOAD_FALLBACK_MS = 2_500

const updateAvailable = ref(false)
const updateDismissed = ref(false)
const updateStatus = ref<UpdateCheckStatus>('idle')
const isStandalone = ref(false)
const deferredPrompt = ref<BeforeInstallPromptEvent | null>(null)
const iosBrowser = ref(false)

let initialized = false
let registration: ServiceWorkerRegistration | null = null
let lastUpdateCheckAt = 0
let periodicTimer: ReturnType<typeof setInterval> | undefined
let reloadingOnUpdate = false
let standaloneQuery: MediaQueryList | null = null
let onStandaloneChange: ((event: MediaQueryListEvent) => void) | null = null
let onBeforeInstallPrompt: ((event: Event) => void) | null = null
let onAppInstalled: (() => void) | null = null
let onVisibilityChange: (() => void) | null = null
let onOnline: (() => void) | null = null
let onControllerChange: (() => void) | null = null

export interface InitPwaOptions {
  /** Defaults to import.meta.env.PROD; exposed so unit tests can exercise registration cleanly. */
  enableServiceWorker?: boolean
  reload?: () => void
}

let reloadPage: () => void = () => window.location.reload()

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false
  const byMedia = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches
  const byIos = Boolean((navigator as { standalone?: boolean }).standalone)
  return byMedia || byIos
}

function detectIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const isIos = /iPad|iPhone|iPod/i.test(ua)
    || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1)
  if (!isIos) return false
  // On iOS, Safari (and WebKit browsers without CriOS/FxiOS/EdgiOS) support Share -> Add to Home Screen best.
  return !/CriOS|FxiOS|EdgiOS/i.test(ua)
}

function markUpdateReady(): void {
  updateAvailable.value = true
  updateDismissed.value = false
  updateStatus.value = 'update-available'
}

function trackInstallingWorker(worker: ServiceWorker | null): void {
  if (!worker) return
  const checkState = (): void => {
    if (worker.state === 'installed' && navigator.serviceWorker?.controller) {
      markUpdateReady()
    }
  }
  worker.addEventListener('statechange', checkState)
  checkState()
}

function bindRegistration(reg: ServiceWorkerRegistration): void {
  registration = reg
  if (reg.waiting && navigator.serviceWorker?.controller) {
    markUpdateReady()
  }
  if (reg.installing) {
    trackInstallingWorker(reg.installing)
  }
  reg.addEventListener('updatefound', () => {
    trackInstallingWorker(reg.installing)
  })
}

async function waitForInstallSettlement(worker: ServiceWorker): Promise<void> {
  if (worker.state === 'installed' || worker.state === 'activated' || worker.state === 'redundant') return
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      worker.removeEventListener('statechange', onState)
      resolve()
    }
    const onState = (): void => {
      if (worker.state === 'installed' || worker.state === 'activated' || worker.state === 'redundant') done()
    }
    const timer = setTimeout(done, INSTALL_WAIT_TIMEOUT_MS)
    worker.addEventListener('statechange', onState)
  })
}

async function checkForUpdatesInternal(force: boolean): Promise<UpdateCheckStatus> {
  if (typeof navigator === 'undefined' || !navigator.onLine) {
    if (force) updateStatus.value = 'offline'
    return 'offline'
  }
  if (!registration) {
    if (force) updateStatus.value = 'unsupported'
    return 'unsupported'
  }
  if (registration.waiting && navigator.serviceWorker?.controller) {
    markUpdateReady()
    return 'update-available'
  }
  const now = Date.now()
  if (!force && now - lastUpdateCheckAt < RESUME_CHECK_THROTTLE_MS) {
    return updateStatus.value
  }
  lastUpdateCheckAt = now
  if (force) updateStatus.value = 'checking'

  try {
    await registration.update()
    if (registration.installing) {
      await waitForInstallSettlement(registration.installing)
    }
    if (registration.waiting && navigator.serviceWorker?.controller) {
      markUpdateReady()
      return 'update-available'
    }
    if (force || updateStatus.value === 'checking') {
      updateStatus.value = 'up-to-date'
    }
    return 'up-to-date'
  } catch {
    if (force) {
      updateStatus.value = navigator.onLine ? 'up-to-date' : 'offline'
    }
    return navigator.onLine ? 'up-to-date' : 'offline'
  }
}

export function initPwa(options: InitPwaOptions = {}): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  reloadPage = options.reload ?? (() => window.location.reload())

  isStandalone.value = detectStandalone()
  iosBrowser.value = detectIosSafari()

  if (typeof window.matchMedia === 'function') {
    standaloneQuery = window.matchMedia('(display-mode: standalone)')
    onStandaloneChange = (event: MediaQueryListEvent) => {
      isStandalone.value = event.matches || Boolean((navigator as { standalone?: boolean }).standalone)
      if (isStandalone.value) deferredPrompt.value = null
    }
    standaloneQuery.addEventListener('change', onStandaloneChange)
  }

  onBeforeInstallPrompt = (event: Event) => {
    event.preventDefault()
    deferredPrompt.value = event as BeforeInstallPromptEvent
  }
  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)

  onAppInstalled = () => {
    deferredPrompt.value = null
    isStandalone.value = true
  }
  window.addEventListener('appinstalled', onAppInstalled)

  const enableSw = options.enableServiceWorker ?? import.meta.env.PROD
  if (!enableSw || !('serviceWorker' in navigator) || !navigator.serviceWorker) return

  let hadControllerAtInit = Boolean(navigator.serviceWorker.controller)
  onControllerChange = () => {
    if (reloadingOnUpdate) {
      reloadingOnUpdate = false
      reloadPage()
    } else if (hadControllerAtInit) {
      // Another tab activated a newer worker while this tab was open.
      markUpdateReady()
    } else {
      // First-ever install claimed this page; no reload needed.
      hadControllerAtInit = true
    }
  }
  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)

  const register = (): void => {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        bindRegistration(reg)
      })
      .catch(() => {
        // Without a service worker the app still works, only not offline.
      })
  }

  if (document.readyState === 'complete') register()
  else window.addEventListener('load', register, { once: true })

  onVisibilityChange = () => {
    if (!document.hidden) void checkForUpdatesInternal(false)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)

  onOnline = () => {
    void checkForUpdatesInternal(false)
  }
  window.addEventListener('online', onOnline)

  periodicTimer = setInterval(() => {
    if (!document.hidden) void checkForUpdatesInternal(false)
  }, PERIODIC_CHECK_MS)
}

export async function checkForUpdates(): Promise<UpdateCheckStatus> {
  return checkForUpdatesInternal(true)
}

export function applyUpdate(): void {
  const waiting = registration?.waiting
  if (waiting) {
    reloadingOnUpdate = true
    waiting.postMessage({ type: 'SKIP_WAITING' })
    setTimeout(() => {
      if (reloadingOnUpdate) {
        reloadingOnUpdate = false
        reloadPage()
      }
    }, RELOAD_FALLBACK_MS)
    return
  }
  reloadPage()
}

export function dismissUpdate(): void {
  updateDismissed.value = true
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const promptEvent = deferredPrompt.value
  if (!promptEvent) return 'unavailable'
  try {
    await promptEvent.prompt()
    const { outcome } = await promptEvent.userChoice
    if (outcome === 'accepted') deferredPrompt.value = null
    return outcome
  } catch {
    return 'unavailable'
  }
}

export async function syncAppBadge(count: number): Promise<void> {
  if (typeof navigator === 'undefined') return
  const nav = navigator as Navigator & {
    setAppBadge?: (contents?: number) => Promise<void>
    clearAppBadge?: () => Promise<void>
  }
  try {
    if (count > 0 && typeof nav.setAppBadge === 'function') {
      await nav.setAppBadge(count)
    } else if (count <= 0 && typeof nav.clearAppBadge === 'function') {
      await nav.clearAppBadge()
    }
  } catch {
    // App Badging API is progressive enhancement; ignore permission/platform rejections.
  }
}

export function usePwa() {
  const appVersion = typeof __MONET_APP_VERSION__ === 'string' ? __MONET_APP_VERSION__ : '0.0.0'
  const buildId = typeof __MONET_BUILD_ID__ === 'string' ? __MONET_BUILD_ID__ : 'local'
  const canInstall = computed(() => !isStandalone.value && Boolean(deferredPrompt.value))
  const isIosInstallable = computed(() => !isStandalone.value && !deferredPrompt.value && iosBrowser.value)
  const showUpdateBanner = computed(() => updateAvailable.value && !updateDismissed.value)

  return {
    appVersion,
    buildId,
    updateAvailable: readonly(updateAvailable),
    updateDismissed: readonly(updateDismissed),
    showUpdateBanner,
    updateStatus: readonly(updateStatus),
    isStandalone: readonly(isStandalone),
    canInstall,
    isIosInstallable,
    checkForUpdates,
    applyUpdate,
    dismissUpdate,
    promptInstall,
    syncAppBadge,
  }
}

/** Resets module-level state and detaches listeners. For unit tests only. */
export function resetPwaForTest(): void {
  clearInterval(periodicTimer)
  periodicTimer = undefined
  if (standaloneQuery && onStandaloneChange) standaloneQuery.removeEventListener('change', onStandaloneChange)
  if (onBeforeInstallPrompt) window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
  if (onAppInstalled) window.removeEventListener('appinstalled', onAppInstalled)
  if (onVisibilityChange) document.removeEventListener('visibilitychange', onVisibilityChange)
  if (onOnline) window.removeEventListener('online', onOnline)
  if (onControllerChange && typeof navigator !== 'undefined' && navigator.serviceWorker) {
    navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
  }
  standaloneQuery = null
  onStandaloneChange = null
  onBeforeInstallPrompt = null
  onAppInstalled = null
  onVisibilityChange = null
  onOnline = null
  onControllerChange = null
  initialized = false
  registration = null
  lastUpdateCheckAt = 0
  reloadingOnUpdate = false
  updateAvailable.value = false
  updateDismissed.value = false
  updateStatus.value = 'idle'
  isStandalone.value = false
  deferredPrompt.value = null
  iosBrowser.value = false
  reloadPage = () => window.location.reload()
}
