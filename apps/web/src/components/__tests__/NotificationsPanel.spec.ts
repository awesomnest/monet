import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import { resetNotificationsState } from '@/composables/useNotifications'
import { useAuthStore } from '@/stores/auth'
import NotificationsPanel from '../NotificationsPanel.vue'

const apiMock = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: [string, string, unknown?]) => apiMock(...args),
}))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const defaultPrefs = {
  enabled: true,
  privacyMode: true,
  budgetWarning: true,
  budgetExceeded: true,
  priceAlerts: true,
  leafletDeals: true,
  backupFailures: true,
  receiptInbox: true,
  shoppingAtShop: true,
  quietHoursStart: null as string | null,
  quietHoursEnd: null as string | null,
}

const sampleSub = {
  id: 'sub-1',
  deviceLabel: 'Pixel 9',
  endpointHost: 'fcm.googleapis.com',
  lastUsedAt: null,
  createdAt: '2026-11-30T10:00:00.000Z',
}

describe('NotificationsPanel', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetNotificationsState()
    apiMock.mockReset()
  })

  function mockInitialLoad(prefs = defaultPrefs, subs = [sampleSub]) {
    apiMock.mockImplementation(async (method, path, body) => {
      if (method === 'GET' && path === '/notifications/preferences') return { ...prefs }
      if (method === 'GET' && path === '/notifications/subscriptions') return [...subs]
      if (method === 'PUT' && path === '/notifications/preferences') return { ...prefs, ...(body as object) }
      if (method === 'DELETE' && path === '/notifications/subscriptions/sub-1') return undefined
      if (method === 'GET' && path === '/notifications/unread-count') return { unread: 1 }
      return {}
    })
  }

  it('shows all triggers including backup failures for ADMIN, saves preferences, and removes devices', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-admin', role: 'ADMIN', locale: 'en', mustChangePassword: false }
    mockInitialLoad()

    const wrapper = mount(NotificationsPanel, { global: { plugins: [i18n] } })
    await flushPromises()

    expect(wrapper.text()).toContain(en.notifications.triggerBudgetWarning)
    expect(wrapper.text()).toContain(en.notifications.triggerBackupFailures)
    expect(wrapper.text()).toContain('Pixel 9')
    expect(wrapper.text()).toContain('fcm.googleapis.com')

    // Save preferences
    await wrapper.find('form').trigger('submit.prevent')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('PUT', '/notifications/preferences', expect.objectContaining({ enabled: true }))
    expect(wrapper.text()).toContain(en.notifications.saved)

    // Remove registered device
    await wrapper.find('.notif-device button').trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('DELETE', '/notifications/subscriptions/sub-1')
    expect(wrapper.text()).not.toContain('Pixel 9')
  })

  it('blocks saving when only one side of quiet hours is filled', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-adult', role: 'ADULT', locale: 'en', mustChangePassword: false }
    mockInitialLoad({ ...defaultPrefs, quietHoursStart: '22:00', quietHoursEnd: null }, [])

    const wrapper = mount(NotificationsPanel, { global: { plugins: [i18n] } })
    await flushPromises()

    // ADULT sees budget triggers but NOT backup failures.
    expect(wrapper.text()).toContain(en.notifications.triggerBudgetWarning)
    expect(wrapper.text()).not.toContain(en.notifications.triggerBackupFailures)

    await wrapper.find('form').trigger('submit.prevent')
    await flushPromises()

    expect(wrapper.text()).toContain(en.notifications.quietHoursIncomplete)
    expect(apiMock).not.toHaveBeenCalledWith('PUT', '/notifications/preferences', expect.anything())
  })

  it('hides money and backup triggers for CHILD and shows standalone heading', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-child', role: 'CHILD', locale: 'en', mustChangePassword: false }
    mockInitialLoad(defaultPrefs, [])

    const wrapper = mount(NotificationsPanel, {
      props: { standalone: true },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    expect(wrapper.find('h1').exists()).toBe(true)
    expect(wrapper.text()).toContain(en.notifications.triggerShoppingAtShop)
    expect(wrapper.text()).not.toContain(en.notifications.triggerBudgetWarning)
    expect(wrapper.text()).not.toContain(en.notifications.triggerBackupFailures)
  })

  it('shows testSent vs testInAppOnly notice based on subscription count', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-admin', role: 'ADMIN', locale: 'en', mustChangePassword: false }
    mockInitialLoad()

    const wrapper = mount(NotificationsPanel, { global: { plugins: [i18n] } })
    await flushPromises()

    // Case 1: push subscriptions exist
    apiMock.mockImplementationOnce(async () => ({ sent: 1, failed: 0, removed: 0, totalSubscriptions: 1 }))
    const sendBtn = wrapper.findAll('button').find((b) => b.text().includes(en.notifications.sendTest))!
    await sendBtn.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Test sent to 1 of 1')

    // Case 2: in-app only (0 subscriptions)
    apiMock.mockImplementationOnce(async () => ({ sent: 0, failed: 0, removed: 0, totalSubscriptions: 0 }))
    await sendBtn.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain(en.notifications.testInAppOnly)
  })
})
