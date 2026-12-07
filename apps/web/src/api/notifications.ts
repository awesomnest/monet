import { api } from './client'

export type NotificationKind =
  | 'BUDGET_WARNING'
  | 'BUDGET_EXCEEDED'
  | 'PRICE_ALERT'
  | 'LEAFLET_DEAL'
  | 'BACKUP_FAILURE'
  | 'RECEIPT_ATTENTION'
  | 'SHOPPING_REQUEST'
  | 'BILL_DUE'
  | 'SYSTEM_TEST'

export interface NotificationPreferences {
  enabled: boolean
  privacyMode: boolean
  budgetWarning: boolean
  budgetExceeded: boolean
  priceAlerts: boolean
  leafletDeals: boolean
  backupFailures: boolean
  receiptInbox: boolean
  shoppingAtShop: boolean
  billReminders?: boolean
  quietHoursStart: string | null
  quietHoursEnd: string | null
}

export interface PushSubscriptionItem {
  id: string
  deviceLabel: string | null
  endpointHost: string
  lastUsedAt: string | null
  createdAt: string
}

export interface NotificationFeedItem {
  id: string
  kind: NotificationKind
  title: string
  body: string
  url: string
  readAt: string | null
  createdAt: string
}

export interface NotificationFeedResponse {
  unreadCount: number
  items: NotificationFeedItem[]
}

export interface TestNotificationResult {
  sent: number
  failed: number
  removed: number
  totalSubscriptions: number
}

export const getVapidPublicKey = () =>
  api<{ publicKey: string }>('GET', '/notifications/vapid-public-key')

export const getNotificationPreferences = () =>
  api<NotificationPreferences>('GET', '/notifications/preferences')

export const updateNotificationPreferences = (patch: Partial<NotificationPreferences>) =>
  api<NotificationPreferences>('PUT', '/notifications/preferences', patch)

export const listPushSubscriptions = () =>
  api<PushSubscriptionItem[]>('GET', '/notifications/subscriptions')

export const registerPushSubscription = (body: {
  endpoint: string
  keys: { p256dh: string; auth: string }
  deviceLabel?: string
}) => api<PushSubscriptionItem>('POST', '/notifications/subscriptions', body)

export const removePushSubscription = (id: string) =>
  api<void>('DELETE', `/notifications/subscriptions/${id}`)

export const unsubscribePushEndpoint = (endpoint: string) =>
  api<{ removed: number }>('POST', '/notifications/subscriptions/unsubscribe', { endpoint })

export const sendTestNotification = () =>
  api<TestNotificationResult>('POST', '/notifications/test')

export const listNotifications = (params?: { limit?: number; unreadOnly?: boolean }) => {
  const qs = new URLSearchParams()
  if (params?.limit) qs.set('limit', String(params.limit))
  if (params?.unreadOnly) qs.set('unreadOnly', 'true')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return api<NotificationFeedResponse>('GET', `/notifications${suffix}`)
}

export const getUnreadNotificationCount = () =>
  api<{ unread: number }>('GET', '/notifications/unread-count')

export const markNotificationRead = (id: string) =>
  api<{ ok: true }>('POST', `/notifications/${id}/read`)

export const markAllNotificationsRead = () =>
  api<{ updated: number }>('POST', '/notifications/read-all')
