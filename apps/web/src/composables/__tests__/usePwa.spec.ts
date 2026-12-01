import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyUpdate,
  checkForUpdates,
  dismissUpdate,
  initPwa,
  promptInstall,
  resetPwaForTest,
  syncAppBadge,
  usePwa,
} from '../usePwa'

function createFakeWorker(initialState: ServiceWorkerState = 'installing') {
  const target = new EventTarget()
  const worker = Object.assign(target, {
    state: initialState,
    postMessage: vi.fn<(message: unknown) => void>(),
  })
  return worker as unknown as ServiceWorker & {
    state: ServiceWorkerState
    postMessage: ReturnType<typeof vi.fn<(message: unknown) => void>>
  }
}

function createFakeRegistration(options?: {
  waiting?: ServiceWorker | null
  installing?: ServiceWorker | null
  onUpdate?: (reg: FakeReg) => Promise<void> | void
}) {
  const target = new EventTarget()
  const reg = Object.assign(target, {
    waiting: options?.waiting ?? null,
    installing: options?.installing ?? null,
    update: vi.fn<() => Promise<void>>(async () => {
      await options?.onUpdate?.(reg)
    }),
  })
  return reg
}

type FakeReg = ReturnType<typeof createFakeRegistration>

function stubServiceWorker(reg: FakeReg, hasController = true) {
  const container = Object.assign(new EventTarget(), {
    controller: hasController ? ({} as ServiceWorker) : null,
    register: vi.fn<(url: string, opts?: RegistrationOptions) => Promise<ServiceWorkerRegistration>>(
      async () => reg as unknown as ServiceWorkerRegistration,
    ),
  })
  Object.defineProperty(navigator, 'serviceWorker', {
    value: container,
    configurable: true,
  })
  return container
}

function stubOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', {
    value,
    configurable: true,
  })
}

function stubMatchMedia(standalone = false) {
  const query = Object.assign(new EventTarget(), { matches: standalone })
  vi.stubGlobal('matchMedia', () => query)
  return query
}

describe('usePwa', () => {
  beforeEach(() => {
    resetPwaForTest()
    stubOnline(true)
    stubMatchMedia(false)
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true })
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  })

  afterEach(() => {
    resetPwaForTest()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('detects a waiting worker, lets user dismiss banner, and applies update via SKIP_WAITING + controllerchange', async () => {
    const waiting = createFakeWorker('installed')
    const reg = createFakeRegistration({ waiting })
    const container = stubServiceWorker(reg, true)
    const reload = vi.fn<() => void>()

    initPwa({ enableServiceWorker: true, reload })
    await vi.waitFor(() => expect(container.register).toHaveBeenCalledWith('/sw.js', { updateViaCache: 'none' }))

    const pwa = usePwa()
    expect(pwa.updateAvailable.value).toBe(true)
    expect(pwa.showUpdateBanner.value).toBe(true)
    expect(pwa.updateStatus.value).toBe('update-available')

    dismissUpdate()
    expect(pwa.showUpdateBanner.value).toBe(false)
    expect(pwa.updateAvailable.value).toBe(true)

    applyUpdate()
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(reload).not.toHaveBeenCalled()

    container.dispatchEvent(new Event('controllerchange'))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not show update banner on first-ever install when there is no active controller', async () => {
    const installing = createFakeWorker('installing')
    const reg = createFakeRegistration({ installing })
    const container = stubServiceWorker(reg, false)

    initPwa({ enableServiceWorker: true, reload: vi.fn<() => void>() })
    await vi.waitFor(() => expect(container.register).toHaveBeenCalled())

    installing.state = 'installed'
    installing.dispatchEvent(new Event('statechange'))

    // Simulate clients.claim() firing controllerchange on first-ever install
    container.controller = installing
    container.dispatchEvent(new Event('controllerchange'))

    const pwa = usePwa()
    expect(pwa.updateAvailable.value).toBe(false)
    expect(pwa.showUpdateBanner.value).toBe(false)
  })

  it('detects updates via manual checkForUpdates() and handles up-to-date, offline, and unsupported states', async () => {
    const pwa = usePwa()
    expect(await checkForUpdates()).toBe('unsupported')
    expect(pwa.updateStatus.value).toBe('unsupported')

    const reg = createFakeRegistration()
    const container = stubServiceWorker(reg, true)
    initPwa({ enableServiceWorker: true, reload: vi.fn<() => void>() })
    await vi.waitFor(() => expect(container.register).toHaveBeenCalled())

    expect(await checkForUpdates()).toBe('up-to-date')
    expect(pwa.updateStatus.value).toBe('up-to-date')
    expect(reg.update).toHaveBeenCalledTimes(1)

    // Simulate a new build appearing on next check
    reg.update.mockImplementationOnce(async () => {
      const next = createFakeWorker('installing')
      reg.installing = next
      reg.dispatchEvent(new Event('updatefound'))
      queueMicrotask(() => {
        next.state = 'installed'
        reg.waiting = next
        reg.installing = null
        next.dispatchEvent(new Event('statechange'))
      })
    })

    expect(await checkForUpdates()).toBe('update-available')
    expect(pwa.updateAvailable.value).toBe(true)

    stubOnline(false)
    expect(await checkForUpdates()).toBe('offline')
    expect(pwa.updateStatus.value).toBe('offline')
  })

  it('throttles automatic update checks on visibilitychange and checks on online', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'))

    const reg = createFakeRegistration()
    const container = stubServiceWorker(reg, true)
    initPwa({ enableServiceWorker: true, reload: vi.fn<() => void>() })
    await vi.waitFor(() => expect(container.register).toHaveBeenCalled())

    // First visibility resume triggers an update check
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
    expect(reg.update).toHaveBeenCalledTimes(1)

    // Second resume 1 minute later is throttled
    vi.advanceTimersByTime(60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
    expect(reg.update).toHaveBeenCalledTimes(1)

    // Resume after 5+ minutes triggers another check
    vi.advanceTimersByTime(5 * 60_000)
    window.dispatchEvent(new Event('online'))
    await Promise.resolve()
    expect(reg.update).toHaveBeenCalledTimes(2)
  })

  it('captures beforeinstallprompt, handles accepted/dismissed install prompts, and tracks appinstalled', async () => {
    initPwa({ enableServiceWorker: false })
    const pwa = usePwa()
    expect(pwa.canInstall.value).toBe(false)
    expect(await promptInstall()).toBe('unavailable')

    const promptFn = vi.fn<() => Promise<void>>(async () => undefined)
    const deferred = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
    })
    window.dispatchEvent(deferred)
    expect(deferred.defaultPrevented).toBe(true)
    expect(pwa.canInstall.value).toBe(true)

    expect(await promptInstall()).toBe('dismissed')
    expect(promptFn).toHaveBeenCalledTimes(1)
    expect(pwa.canInstall.value).toBe(true)

    const acceptedDeferred = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: vi.fn<() => Promise<void>>(async () => undefined),
      userChoice: Promise.resolve({ outcome: 'accepted' as const }),
    })
    window.dispatchEvent(acceptedDeferred)
    expect(await promptInstall()).toBe('accepted')
    expect(pwa.canInstall.value).toBe(false)

    window.dispatchEvent(new Event('appinstalled'))
    expect(pwa.isStandalone.value).toBe(true)
  })

  it('detects iOS Safari installability only when not standalone', () => {
    const uaSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    )
    initPwa({ enableServiceWorker: false })
    const pwa = usePwa()
    expect(pwa.isIosInstallable.value).toBe(true)

    resetPwaForTest()
    stubMatchMedia(true)
    initPwa({ enableServiceWorker: false })
    expect(usePwa().isIosInstallable.value).toBe(false)
    uaSpy.mockRestore()
  })

  it('syncs and clears the App Badge safely', async () => {
    const setAppBadge = vi.fn<(count?: number) => Promise<void>>(async () => undefined)
    const clearAppBadge = vi.fn<() => Promise<void>>(async () => undefined)
    Object.defineProperty(navigator, 'setAppBadge', { value: setAppBadge, configurable: true })
    Object.defineProperty(navigator, 'clearAppBadge', { value: clearAppBadge, configurable: true })

    await syncAppBadge(4)
    expect(setAppBadge).toHaveBeenCalledWith(4)

    await syncAppBadge(0)
    expect(clearAppBadge).toHaveBeenCalledTimes(1)

    setAppBadge.mockRejectedValueOnce(new Error('denied'))
    await expect(syncAppBadge(2)).resolves.toBeUndefined()
  })
})
