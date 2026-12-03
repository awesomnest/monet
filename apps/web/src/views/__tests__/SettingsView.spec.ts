import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { defineComponent, h } from 'vue'
import en from '@/i18n/en'
import { ApiError } from '@/api/client'
import { listFoodPrincipals } from '@/api/daliFoodService'
import { useAuthStore } from '@/stores/auth'
import PasswordView from '../PasswordView.vue'
import SettingsView from '../SettingsView.vue'

vi.mock('@/api/daliFoodService', () => ({ listFoodPrincipals: vi.fn<typeof listFoodPrincipals>() }))
const listPrincipals = vi.mocked(listFoodPrincipals)

beforeEach(() => {
  listPrincipals.mockReset().mockRejectedValue(new ApiError(404, 'NOT_FOUND'))
})

const StubPage = defineComponent({
  name: 'StubPage',
  setup() {
    return () => h('div', { class: 'stub-page' }, 'ok')
  },
})

function buildRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/upload', name: 'upload', component: StubPage },
      { path: '/login', name: 'login', component: StubPage },
      { path: '/password', name: 'password', component: PasswordView },
      {
        path: '/settings',
        component: SettingsView,
        children: [
          { path: 'accounts', name: 'settings-accounts', component: StubPage },
          { path: 'persons', name: 'settings-persons', component: StubPage },
          { path: 'categories', name: 'settings-categories', component: StubPage },
          { path: 'catalogue', name: 'settings-catalogue', component: StubPage },
          { path: 'users', name: 'settings-users', component: StubPage },
          { path: 'notifications', name: 'settings-notifications', component: StubPage },
          { path: 'password', name: 'settings-password', component: PasswordView, props: { embedded: true } },
          { path: 'currencies', name: 'settings-currencies', component: StubPage },
          { path: 'ai', name: 'settings-ai', component: StubPage },
          { path: 'price-warnings', name: 'settings-price-warnings', component: StubPage },
          { path: 'backup', name: 'settings-backup', component: StubPage },
          { path: 'system', name: 'settings-system', component: StubPage },
          { path: 'audit-logs', name: 'settings-audit-logs', component: StubPage },
          { path: 'dali', name: 'settings-dali', component: StubPage },
        ],
      },
    ],
  })
}

async function mountSettings(role: 'ADMIN' | 'ADULT', path: string) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore()
  auth.user = { id: `u-${role}`, role, locale: 'en', mustChangePassword: false }

  const router = buildRouter()
  await router.push(path)
  await router.isReady()

  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    global: { plugins: [pinia, i18n, router] },
  })
  await flushPromises()
  return { wrapper, router }
}

describe('SettingsView and PasswordView', () => {
  it('shows Access -> Users and Change password for ADMIN', async () => {
    const { wrapper } = await mountSettings('ADMIN', '/settings/password')
    try {
      const navs = wrapper.findAll('nav.monet-tabs')
      expect(navs).toHaveLength(2)
      expect(navs[0]!.text()).toContain('Household')
      expect(navs[0]!.text()).toContain('Catalogue')
      expect(navs[0]!.text()).toContain('Access')
      expect(navs[0]!.text()).toContain('System')
      expect(navs[1]!.text()).toContain('Users')
      expect(navs[1]!.text()).toContain('Notifications')
      expect(navs[1]!.text()).toContain('Change password')
      expect(wrapper.find('section.password-panel h2').text()).toBe('Change password')
      expect(wrapper.findAll('h1')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('shows Access -> Notifications and Change password (without Users or System) for ADULT', async () => {
    const { wrapper } = await mountSettings('ADULT', '/settings/password')
    try {
      const navs = wrapper.findAll('nav.monet-tabs')
      expect(navs).toHaveLength(2)
      expect(navs[0]!.text()).toContain('Household')
      expect(navs[0]!.text()).toContain('Catalogue')
      expect(navs[0]!.text()).toContain('Access')
      expect(navs[0]!.text()).not.toContain('System')
      expect(navs[1]!.text()).toContain('Notifications')
      expect(navs[1]!.text()).toContain('Change password')
      expect(navs[1]!.text()).not.toContain('Users')
      expect(wrapper.find('section.password-panel h2').text()).toBe('Change password')
      expect(listPrincipals).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('shows the DALI link in System for an enabled administrator', async () => {
    listPrincipals.mockResolvedValue([])
    const { wrapper } = await mountSettings('ADMIN', '/settings/system')
    try {
      expect(wrapper.get('a[href="/settings/dali"]').text()).toBe(en.dali.title)
      expect(listPrincipals).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps DALI hidden and redirects a deep link while the service is disabled', async () => {
    const { wrapper, router } = await mountSettings('ADMIN', '/settings/dali')
    try {
      expect(router.currentRoute.value.name).toBe('settings-system')
      expect(wrapper.find('a[href="/settings/dali"]').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('renders standalone AuthPanel with Back to upload for voluntary CHILD password change, and hides it when forced', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const auth = useAuthStore()
    auth.user = { id: 'u-child', role: 'CHILD', locale: 'en', mustChangePassword: false }

    const router = buildRouter()
    await router.push('/password')
    await router.isReady()
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

    const wrapper = mount(PasswordView, {
      global: { plugins: [pinia, i18n, router] },
    })
    try {
      expect(wrapper.find('section.auth-panel h1').text()).toBe('Change password')
      expect(wrapper.find('a.password-back').text()).toContain('Back to upload')

      auth.user = { id: 'u-child', role: 'CHILD', locale: 'en', mustChangePassword: true }
      await flushPromises()
      expect(wrapper.find('a.password-back').exists()).toBe(false)
      expect(wrapper.find('.auth-note').text()).toContain('must set a new password')
    } finally {
      wrapper.unmount()
    }
  })
})
