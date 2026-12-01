import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  disablePushOnDevice,
  enablePushOnDevice,
  markAllRead,
  markRead,
  refreshNotifications,
  refreshUnreadCount,
  resetNotificationsState,
  unsubscribePushOnLogout,
  urlBase64ToUint8Array,
  useNotifications,
} from '../useNotifications'

const apiMock = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: [string, string, unknown?]) => apiMock(...args),
}))

describe('useNotifications', () => {
  const originalNotification = globalThis.Notification
  const originalPushManager = (globalThis as Record<string, unknown>).PushManager
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')

  beforeEach(() => {
    resetNotificationsState()
    apiMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: originalNotification,
    })
    if (originalPushManager === undefined) {
      delete (globalThis as Record<string, unknown>).PushManager
    } else {
      Object.defineProperty(globalThis, 'PushManager', {
        configurable: true,
        writable: true,
        value: originalPushManager,
      })
    }
    if (originalServiceWorker) {
      Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker)
    } else {
      delete (navigator as unknown as Record<string, unknown>).serviceWorker
    }
  })

  it('converts base64url strings to Uint8Array cleanly', () => {
    // "hello" in base64url is "aGVsbG8"
    const bytes = urlBase64ToUint8Array('aGVsbG8')
    expect([...bytes]).toEqual([104, 101, 108, 108, 111])
  })

  it('primes the first unread count without popping a browser Notification, then announces only on increase', async () => {
    const notifCtor = vi.fn<(title: string, opts?: unknown) => void>()
    class FakeNotification {
      static permission: NotificationPermission = 'granted'
      static requestPermission = vi.fn<() => Promise<NotificationPermission>>(async () => 'granted')
      constructor(title: string, opts?: unknown) {
        notifCtor(title, opts)
      }
    }
    Object.defineProperty(globalThis, 'Notification', { configurable: true, writable: true, value: FakeNotification })
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })

    // 1. First poll after login: primes baseline at 2, does NOT pop an alert.
    apiMock.mockResolvedValueOnce({ unread: 2 })
    await expect(refreshUnreadCount(true)).resolves.toBe(2)
    expect(notifCtor).not.toHaveBeenCalled()

    // 2. Second poll increases to 3 -> fetches latest unread and pops browser Notification.
    apiMock
      .mockResolvedValueOnce({ unread: 3 })
      .mockResolvedValueOnce({
        unreadCount: 3,
        items: [
          {
            id: 'n-1',
            kind: 'SHOPPING_REQUEST',
            title: 'Groceries',
            body: 'Kid added Milk',
            url: '/shopping-lists',
            readAt: null,
            createdAt: '2026-11-30T10:00:00.000Z',
          },
        ],
      })
    await expect(refreshUnreadCount(true)).resolves.toBe(3)
    expect(notifCtor).toHaveBeenCalledWith('Groceries', expect.objectContaining({
      body: 'Kid added Milk',
      icon: '/icon-192.png',
    }))
  })

  it('supports optimistic markRead and markAllRead', async () => {
    apiMock.mockResolvedValueOnce({
      unreadCount: 2,
      items: [
        { id: 'n-1', kind: 'SYSTEM_TEST', title: 'A', body: 'B', url: '/', readAt: null, createdAt: '2026-11-30T10:00:00.000Z' },
        { id: 'n-2', kind: 'SYSTEM_TEST', title: 'C', body: 'D', url: '/', readAt: null, createdAt: '2026-11-30T10:01:00.000Z' },
      ],
    })
    await refreshNotifications()
    const state = useNotifications()
    expect(state.unreadCount.value).toBe(2)

    apiMock.mockResolvedValueOnce({ ok: true })
    await markRead('n-1')
    expect(state.unreadCount.value).toBe(1)
    expect(state.items.value[0]?.readAt).toBeTruthy()

    apiMock.mockResolvedValueOnce({ updated: 1 })
    await markAllRead()
    expect(state.unreadCount.value).toBe(0)
    expect(state.items.value.every((i) => i.readAt !== null)).toBe(true)
  })

  it('enables push, disables push, and never throws during logout', async () => {
    const unsubscribe = vi.fn<() => Promise<boolean>>(async () => true)
    const fakeSub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
      toJSON: () => ({ keys: { p256dh: 'p256dh-key', auth: 'auth-key' } }),
      getKey: () => null,
      unsubscribe,
    }
    let currentSub: typeof fakeSub | null = null
    const pushManager = {
      getSubscription: vi.fn<() => Promise<typeof fakeSub | null>>(async () => currentSub),
      subscribe: vi.fn<() => Promise<typeof fakeSub>>(async () => {
        currentSub = fakeSub
        return fakeSub
      }),
    }
    const fakeReg = { pushManager }

    Object.defineProperty(globalThis, 'PushManager', { configurable: true, writable: true, value: function PushManager() {} })
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      writable: true,
      value: {
        permission: 'default',
        requestPermission: vi.fn<() => Promise<NotificationPermission>>(async () => 'granted'),
      },
    })
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { getRegistration: async () => fakeReg, ready: Promise.resolve(fakeReg) },
    })

    apiMock
      .mockResolvedValueOnce({ publicKey: 'aGVsbG8' })
      .mockResolvedValueOnce({ id: 'sub-row-1', deviceLabel: 'Linux', endpointHost: 'fcm.googleapis.com', lastUsedAt: null, createdAt: '2026-11-30T10:00:00.000Z' })

    await expect(enablePushOnDevice()).resolves.toBe('enabled')
    expect(useNotifications().pushSubscribed.value).toBe(true)
    expect(apiMock).toHaveBeenCalledWith(
      'POST',
      '/notifications/subscriptions',
      expect.objectContaining({
        endpoint: fakeSub.endpoint,
        keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
      }),
    )

    apiMock.mockResolvedValueOnce({ removed: 1 })
    await disablePushOnDevice()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(useNotifications().pushSubscribed.value).toBe(false)

    // Logout must never throw even if unsubscribe fails.
    currentSub = fakeSub
    apiMock.mockRejectedValueOnce(new Error('offline'))
    await expect(unsubscribePushOnLogout()).resolves.toBeUndefined()
    expect(useNotifications().unreadCount.value).toBe(0)
  })
})
