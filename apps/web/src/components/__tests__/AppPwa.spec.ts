import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from '@/App.vue'
import { initPwa, resetPwaForTest } from '@/composables/usePwa'
import en from '@/i18n/en'
import sk from '@/i18n/sk'
import { useAuthStore } from '@/stores/auth'

const { api } = vi.hoisted(() => ({
  api: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
}))

vi.mock('@/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/client')>(),
  api,
}))

async function mountApp(path = '/login') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: 'login', component: { template: '<div>Login</div>' } },
      { path: '/', name: 'home', component: { template: '<div>Home</div>' } },
      { path: '/transactions', name: 'transactions', component: { template: '<div>Tx</div>' } },
      { path: '/budgets', name: 'budgets', component: { template: '<div>Budgets</div>' } },
      { path: '/reports', name: 'reports', component: { template: '<div>Reports</div>' } },
      { path: '/shopping', name: 'shopping', component: { template: '<div>Shopping</div>' } },
      { path: '/pocket-money', name: 'pocket-money', component: { template: '<div>PocketMoney</div>' } },
      { path: '/events', name: 'events', component: { template: '<div>Events</div>' } },
      { path: '/tags', name: 'tags', component: { template: '<div>Tags</div>' } },
      { path: '/warranties', name: 'warranties', component: { template: '<div>Warranties</div>' } },
      { path: '/inbox', name: 'inbox', component: { template: '<div>Inbox</div>' } },
      { path: '/mapping', name: 'mapping', component: { template: '<div>Mapping</div>' } },
      { path: '/upload', name: 'upload', component: { template: '<div>Upload</div>' } },
      { path: '/settings/accounts', name: 'settings-accounts', component: { template: '<div>Settings</div>' } },
    ],
  })
  await router.push(path)
  await router.isReady()

  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en, sk } })
  const wrapper = mount(App, {
    global: {
      plugins: [pinia, router, i18n],
    },
  })
  return { wrapper, auth: useAuthStore(), router }
}

describe('App.vue PWA shell integration', () => {
  beforeEach(() => {
    resetPwaForTest()
    api.mockReset()
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true })
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  })

  afterEach(() => {
    resetPwaForTest()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('shows the update banner even while signed out and supports Update now / Later', async () => {
    const waiting = Object.assign(new EventTarget(), {
      state: 'installed',
      postMessage: vi.fn<(message: unknown) => void>(),
    })
    const reg = Object.assign(new EventTarget(), {
      waiting,
      installing: null,
      update: vi.fn<() => Promise<void>>(async () => undefined),
    })
    const swContainer = Object.assign(new EventTarget(), {
      controller: {},
      register: vi.fn<() => Promise<typeof reg>>(async () => reg),
    })
    Object.defineProperty(navigator, 'serviceWorker', { value: swContainer, configurable: true })

    initPwa({ enableServiceWorker: true, reload: vi.fn<() => void>() })
    await flushPromises()

    const { wrapper } = await mountApp('/login')
    try {
      expect(wrapper.text()).toContain('A newer version of MONET is ready.')
      const buttons = wrapper.findAll('.shell-banner__actions button')
      expect(buttons[0]!.text()).toContain('Update now')
      expect(buttons[1]!.text()).toContain('Later')

      await buttons[0]!.trigger('click')
      expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })

      await buttons[1]!.trigger('click')
      expect(wrapper.text()).not.toContain('A newer version of MONET is ready.')
    } finally {
      wrapper.unmount()
    }
  })

  it('syncs the App Badge with the open Inbox plus unread notification count and clears it when signed out', async () => {
    const setAppBadge = vi.fn<(count?: number) => Promise<void>>(async () => undefined)
    const clearAppBadge = vi.fn<() => Promise<void>>(async () => undefined)
    Object.defineProperty(navigator, 'setAppBadge', { value: setAppBadge, configurable: true })
    Object.defineProperty(navigator, 'clearAppBadge', { value: clearAppBadge, configurable: true })
    api.mockImplementation(async (_method, path) => {
      if (path === '/inbox/count') return { total: 7 }
      if (path === '/notifications/unread-count') return { unread: 2 }
      return {}
    })

    const { wrapper, auth } = await mountApp('/')
    try {
      auth.user = { id: 'u1', role: 'ADMIN', locale: 'en', mustChangePassword: false }
      await flushPromises()
      expect(setAppBadge).toHaveBeenLastCalledWith(9)
      expect(wrapper.find('.notif-trigger').exists()).toBe(true)

      auth.user = null
      await flushPromises()
      expect(clearAppBadge).toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})
