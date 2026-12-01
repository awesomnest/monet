import { readonly, ref } from 'vue'
import {
  getUnreadNotificationCount,
  getVapidPublicKey,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  registerPushSubscription,
  unsubscribePushEndpoint,
  type NotificationFeedItem,
} from '@/api/notifications'

const unreadCount = ref(0)
const items = ref<NotificationFeedItem[]>([])
const loading = ref(false)
const pushSubscribed = ref(false)
const pushPermission = ref<NotificationPermission | 'unsupported'>('unsupported')
let lastKnownUnread = -1
let lastAnnouncedId: string | null = null

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  const buffer = new ArrayBuffer(rawData.length)
  const output = new Uint8Array(buffer)
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i)
  }
  return output
}

export function isPushSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

function readPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return Notification.permission
}

function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Browser'
  const ua = navigator.userAgent || ''
  if (/iPhone/i.test(ua)) return 'iPhone'
  if (/iPad/i.test(ua)) return 'iPad'
  if (/Android/i.test(ua)) return 'Android'
  if (/Mac OS X/i.test(ua)) return 'macOS'
  if (/Windows/i.test(ua)) return 'Windows'
  if (/Linux/i.test(ua)) return 'Linux'
  return 'Browser'
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) return ''
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function getActiveRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSupported()) return null
  try {
    const existing = await navigator.serviceWorker.getRegistration()
    return existing ?? (await navigator.serviceWorker.ready)
  } catch {
    return null
  }
}

export async function syncPushStatus(): Promise<void> {
  pushPermission.value = readPermission()
  if (!isPushSupported()) {
    pushSubscribed.value = false
    return
  }
  const reg = await getActiveRegistration()
  if (!reg?.pushManager) {
    pushSubscribed.value = false
    return
  }
  try {
    const sub = await reg.pushManager.getSubscription()
    pushSubscribed.value = Boolean(sub)
  } catch {
    pushSubscribed.value = false
  }
}

export async function refreshUnreadCount(announceIfOpen = false): Promise<number> {
  try {
    const response = await getUnreadNotificationCount()
    const unread = Number.isFinite(response?.unread) ? Math.max(0, response.unread) : 0
    // The first count after login only primes the baseline: an existing backlog never pops an alert.
    const increased = lastKnownUnread >= 0 && unread > lastKnownUnread
    unreadCount.value = unread
    lastKnownUnread = unread

    if (
      announceIfOpen &&
      increased &&
      typeof document !== 'undefined' &&
      !document.hidden &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted' &&
      !pushSubscribed.value
    ) {
      // 100% LAN/offline-safe browser alert while the app is open without a push relay.
      const latest = await listNotifications({ limit: 1, unreadOnly: true }).catch(() => null)
      const first = latest?.items[0]
      if (first && first.id !== lastAnnouncedId) {
        lastAnnouncedId = first.id
        try {
          new Notification(first.title, {
            body: first.body,
            icon: '/icon-192.png',
            tag: `monet-inapp-${first.id}`,
          })
        } catch {
          // Some mobile browsers require ServiceWorkerRegistration.showNotification instead.
        }
      }
    }
    return unread
  } catch {
    return unreadCount.value
  }
}

export async function refreshNotifications(limit = 30): Promise<void> {
  loading.value = true
  try {
    const data = await listNotifications({ limit })
    items.value = data.items
    unreadCount.value = data.unreadCount
    lastKnownUnread = data.unreadCount
  } finally {
    loading.value = false
  }
}

export async function markRead(id: string): Promise<void> {
  const target = items.value.find((item) => item.id === id)
  if (target && !target.readAt) {
    target.readAt = new Date().toISOString()
    unreadCount.value = Math.max(0, unreadCount.value - 1)
    lastKnownUnread = unreadCount.value
  }
  await markNotificationRead(id).catch(() => undefined)
}

export async function markAllRead(): Promise<void> {
  const now = new Date().toISOString()
  items.value = items.value.map((item) => (item.readAt ? item : { ...item, readAt: now }))
  unreadCount.value = 0
  lastKnownUnread = 0
  await markAllNotificationsRead().catch(() => undefined)
}

export async function enablePushOnDevice(): Promise<'enabled' | 'denied' | 'unsupported' | 'error'> {
  if (!isPushSupported()) {
    pushPermission.value = 'unsupported'
    return 'unsupported'
  }
  const permission = await Notification.requestPermission()
  pushPermission.value = permission
  if (permission !== 'granted') return 'denied'

  const reg = await getActiveRegistration()
  if (!reg?.pushManager) return 'unsupported'

  try {
    const { publicKey } = await getVapidPublicKey()
    let sub = await reg.pushManager.getSubscription()
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      })
    }
    const json = typeof sub.toJSON === 'function' ? sub.toJSON() : {}
    const p256dh = json.keys?.p256dh || arrayBufferToBase64Url(sub.getKey('p256dh'))
    const auth = json.keys?.auth || arrayBufferToBase64Url(sub.getKey('auth'))
    if (!sub.endpoint || !p256dh || !auth) return 'error'

    await registerPushSubscription({
      endpoint: sub.endpoint,
      keys: { p256dh, auth },
      deviceLabel: detectDeviceLabel(),
    })
    pushSubscribed.value = true
    return 'enabled'
  } catch {
    return 'error'
  }
}

export async function disablePushOnDevice(): Promise<void> {
  const reg = await getActiveRegistration()
  const sub = await reg?.pushManager?.getSubscription().catch(() => null)
  if (sub) {
    const endpoint = sub.endpoint
    await unsubscribePushEndpoint(endpoint).catch(() => undefined)
    await sub.unsubscribe().catch(() => undefined)
  }
  pushSubscribed.value = false
}

export async function unsubscribePushOnLogout(): Promise<void> {
  try {
    await disablePushOnDevice()
  } catch {
    // Logout must always complete even if offline or SW is unavailable.
  }
  resetNotificationsState()
}

export function resetNotificationsState(): void {
  unreadCount.value = 0
  items.value = []
  lastKnownUnread = -1
  lastAnnouncedId = null
  pushSubscribed.value = false
}

export function useNotifications() {
  return {
    unreadCount: readonly(unreadCount),
    items: readonly(items),
    loading: readonly(loading),
    pushSupported: isPushSupported(),
    pushPermission: readonly(pushPermission),
    pushSubscribed: readonly(pushSubscribed),
    syncPushStatus,
    refreshUnreadCount,
    refreshNotifications,
    markRead,
    markAllRead,
    enablePushOnDevice,
    disablePushOnDevice,
    unsubscribePushOnLogout,
  }
}
