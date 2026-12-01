import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import en from '@/i18n/en'
import { refreshUnreadCount, resetNotificationsState } from '@/composables/useNotifications'
import { useAuthStore } from '@/stores/auth'
import NotificationBell from '../NotificationBell.vue'

const apiMock = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: [string, string, unknown?]) => apiMock(...args),
}))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/budgets', name: 'budgets', component: { template: '<div />' } },
      { path: '/notifications', name: 'notifications', component: { template: '<div />' } },
      { path: '/settings/notifications', name: 'settings-notifications', component: { template: '<div />' } },
    ],
  })
}

const UiDialogStub = {
  props: ['modelValue', 'title'],
  emits: ['update:modelValue'],
  template: `
    <div>
      <div @click="$emit('update:modelValue', !modelValue)"><slot name="trigger" /></div>
      <div v-if="modelValue" class="dialog-body"><slot /></div>
    </div>
  `,
}

describe('NotificationBell', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetNotificationsState()
    apiMock.mockReset()
  })

  it('caps badge display at 99+, loads feed on open, marks item read, and navigates safely', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-1', role: 'ADULT', locale: 'en', mustChangePassword: false }
    const router = makeRouter()
    await router.push('/')
    await router.isReady()

    apiMock.mockResolvedValueOnce({ unread: 120 })
    await refreshUnreadCount(false)

    const wrapper = mount(NotificationBell, {
      props: { offline: false },
      global: {
        plugins: [i18n, router],
        stubs: { UiDialog: UiDialogStub },
      },
    })

    expect(wrapper.find('.notif-badge').text()).toBe('99+')

    // Open drawer -> loads notifications
    apiMock.mockResolvedValueOnce({
      unreadCount: 2,
      items: [
        {
          id: 'n-safe',
          kind: 'BUDGET_WARNING',
          title: 'Groceries budget',
          body: '85% used',
          url: '/budgets',
          readAt: null,
          createdAt: '2026-11-30T10:00:00.000Z',
        },
        {
          id: 'n-evil',
          kind: 'SYSTEM_TEST',
          title: 'Suspicious',
          body: 'External link',
          url: 'https://evil.example/phish',
          readAt: null,
          createdAt: '2026-11-30T10:01:00.000Z',
        },
      ],
    })
    await wrapper.find('.notif-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('.notif-settings-link').attributes('href')).toBe('/settings/notifications')
    const buttons = wrapper.findAll('.notif-item__button')
    expect(buttons).toHaveLength(2)

    // Click safe item -> marks read and navigates to /budgets
    apiMock.mockResolvedValueOnce({ ok: true })
    await buttons[0]!.trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('POST', '/notifications/n-safe/read')
    expect(router.currentRoute.value.path).toBe('/budgets')

    // Reopen drawer and click unsafe external URL -> sanitized to '/'
    apiMock.mockResolvedValueOnce({
      unreadCount: 1,
      items: [
        {
          id: 'n-evil',
          kind: 'SYSTEM_TEST',
          title: 'Suspicious',
          body: 'External link',
          url: 'https://evil.example/phish',
          readAt: null,
          createdAt: '2026-11-30T10:01:00.000Z',
        },
      ],
    })
    await wrapper.find('.notif-trigger').trigger('click')
    await flushPromises()

    apiMock.mockResolvedValueOnce({ ok: true })
    await wrapper.find('.notif-item__button').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('routes CHILD settings link to /notifications and supports mark-all-read', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-child', role: 'CHILD', locale: 'en', mustChangePassword: false }
    const router = makeRouter()
    await router.push('/')
    await router.isReady()

    apiMock.mockResolvedValueOnce({ unread: 1 })
    await refreshUnreadCount(false)

    const wrapper = mount(NotificationBell, {
      props: { offline: false },
      global: {
        plugins: [i18n, router],
        stubs: { UiDialog: UiDialogStub },
      },
    })

    apiMock.mockResolvedValueOnce({
      unreadCount: 1,
      items: [
        {
          id: 'n-1',
          kind: 'SHOPPING_REQUEST',
          title: 'List',
          body: 'Added Milk',
          url: '/shopping-lists',
          readAt: null,
          createdAt: '2026-11-30T10:00:00.000Z',
        },
      ],
    })
    await wrapper.find('.notif-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('.notif-settings-link').attributes('href')).toBe('/notifications')

    apiMock.mockResolvedValueOnce({ updated: 1 })
    const markAllBtn = wrapper.findAll('button').find((b) => b.text().includes(en.notifications.markAllRead))!
    await markAllBtn.trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('POST', '/notifications/read-all')
    expect(wrapper.find('.notif-badge').exists()).toBe(false)
  })
})
