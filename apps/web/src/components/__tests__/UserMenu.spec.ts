import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import { defineComponent, h } from 'vue'
import { initPwa, resetPwaForTest } from '@/composables/usePwa'
import en from '@/i18n/en'
import sk from '@/i18n/sk'
import { useAuthStore } from '@/stores/auth'
import UserMenu from '../UserMenu.vue'

const { api } = vi.hoisted(() => ({
  api: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
}))

vi.mock('@/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/client')>(),
  api,
}))

const RouterLinkStub = defineComponent({
  name: 'RouterLink',
  props: { to: { type: [String, Object], required: true } },
  setup(props, { slots, attrs }) {
    return () => h('a', { ...attrs, 'data-to': JSON.stringify(props.to) }, slots.default?.())
  },
})

const UiDialogStub = defineComponent({
  name: 'UiDialog',
  props: { modelValue: Boolean, title: String, placement: String },
  emits: ['update:modelValue'],
  setup(props, { slots }) {
    return () => h('div', { 'data-dialog': props.placement, 'data-title': props.title }, [
      slots.trigger?.(),
      props.modelValue ? h('div', { class: 'dialog-body' }, slots.default?.()) : null,
    ])
  },
})

function stubMatchMedia(prefersDark = false): void {
  const system = Object.assign(new EventTarget(), { matches: prefersDark })
  vi.stubGlobal('matchMedia', () => system)
}

function mountMenu(options: {
  open?: boolean
  signedIn?: boolean
  canNavigate?: boolean
  showMoney?: boolean
  offline?: boolean
  role?: 'ADMIN' | 'ADULT' | 'CHILD'
  offlineMode?: boolean
  bootstrap?: true
} = {}) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore()
  if (options.role) {
    auth.user = {
      id: `user-${options.role}`,
      role: options.role,
      locale: 'en',
      mustChangePassword: false,
      ...(options.bootstrap ? { bootstrap: true as const } : {}),
    }
  }
  auth.offlineMode = Boolean(options.offlineMode)

  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en, sk } })
  const wrapper = mount(UserMenu, {
    props: {
      modelValue: options.open ?? true,
      signedIn: options.signedIn ?? Boolean(options.role),
      canNavigate: options.canNavigate ?? Boolean(options.role),
      showMoney: options.showMoney ?? (options.role === 'ADMIN' || options.role === 'ADULT'),
      offline: options.offline ?? false,
    },
    global: {
      plugins: [pinia, i18n],
      stubs: {
        RouterLink: RouterLinkStub,
        UiDialog: UiDialogStub,
      },
    },
  })
  return { wrapper, auth, i18n }
}

describe('UserMenu', () => {
  beforeEach(() => {
    resetPwaForTest()
    localStorage.clear()
    delete document.documentElement.dataset.theme
    api.mockReset()
    stubMatchMedia(false)
  })

  afterEach(() => {
    resetPwaForTest()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    localStorage.clear()
    delete document.documentElement.dataset.theme
  })

  it('shows only Preferences (language + single cycling theme icon) when signed out', () => {
    const { wrapper } = mountMenu({ signedIn: false, canNavigate: false, showMoney: false })
    try {
      expect(wrapper.get('[data-dialog="profile"]').attributes('data-title')).toBe('Preferences')
      expect(wrapper.find('.profile-identity').exists()).toBe(false)
      expect(wrapper.find('.profile-links').exists()).toBe(false)
      expect(wrapper.find('#monet-language').exists()).toBe(true)
      expect(wrapper.find('.theme-cycle-button').exists()).toBe(true)
      expect(wrapper.find('.profile-pwa').exists()).toBe(true)
      expect(wrapper.get('.profile-pwa__meta').text()).toContain('MONET v')
    } finally {
      wrapper.unmount()
    }
  })

  it('cycles theme mode System -> Light -> Dark -> System on each click of the single icon button', async () => {
    const { wrapper } = mountMenu({ signedIn: false, canNavigate: false, showMoney: false })
    try {
      const btn = wrapper.get('.theme-cycle-button')
      expect(btn.attributes('aria-label')).toBe('Appearance: System')
      expect(wrapper.get('.profile-theme-value').text()).toBe('System')
      expect(document.documentElement.dataset.theme).toBe('light')

      await btn.trigger('click')
      expect(btn.attributes('aria-label')).toBe('Appearance: Light')
      expect(wrapper.get('.profile-theme-value').text()).toBe('Light')
      expect(localStorage.getItem('monet.theme')).toBe('light')
      expect(document.documentElement.dataset.theme).toBe('light')

      await btn.trigger('click')
      expect(btn.attributes('aria-label')).toBe('Appearance: Dark')
      expect(wrapper.get('.profile-theme-value').text()).toBe('Dark')
      expect(localStorage.getItem('monet.theme')).toBe('dark')
      expect(document.documentElement.dataset.theme).toBe('dark')

      await btn.trigger('click')
      expect(btn.attributes('aria-label')).toBe('Appearance: System')
      expect(wrapper.get('.profile-theme-value').text()).toBe('System')
      expect(localStorage.getItem('monet.theme')).toBeNull()
    } finally {
      wrapper.unmount()
    }
  })

  it('shows Settings and Log out (and omits Change password) for ADMIN and ADULT', async () => {
    api.mockResolvedValue({ email: 'jana@example.com', person: { name: 'Jana Novak' } })
    const { wrapper } = mountMenu({ open: false, role: 'ADULT' })
    try {
      await wrapper.setProps({ modelValue: true })
      await flushPromises()
      expect(api).toHaveBeenCalledWith('GET', '/auth/me')
      expect(wrapper.get('.profile-avatar').text()).toBe('JN')
      expect(wrapper.get('.profile-identity').text()).toContain('Jana Novak')
      expect(wrapper.get('.profile-identity').text()).toContain('Adult')

      const links = wrapper.findAll('.profile-links a')
      expect(links).toHaveLength(1)
      expect(links[0]!.text()).toContain('Settings')
      expect(links[0]!.attributes('data-to')).toBe(JSON.stringify({ name: 'settings-accounts' }))
      expect(wrapper.get('.profile-links').text()).not.toContain('Change password')

      await wrapper.get('.profile-links button').trigger('click')
      expect(wrapper.emitted('logout')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('shows Change password and Log out (and never shows Settings) for CHILD', async () => {
    api.mockResolvedValue({ email: 'lukas@example.com', person: { name: 'Lukas Novak' } })
    const { wrapper } = mountMenu({ open: false, role: 'CHILD', showMoney: false })
    try {
      await wrapper.setProps({ modelValue: true })
      await flushPromises()

      const links = wrapper.findAll('.profile-links a')
      expect(links).toHaveLength(1)
      expect(links[0]!.text()).toContain('Change password')
      expect(links[0]!.attributes('data-to')).toBe(JSON.stringify({ name: 'password' }))
      expect(wrapper.get('.profile-links').text()).not.toContain('Settings')
    } finally {
      wrapper.unmount()
    }
  })

  it('skips /auth/me and hides Settings/Change password in offline mode', async () => {
    const { wrapper } = mountMenu({
      open: false,
      role: 'ADULT',
      showMoney: false,
      offline: true,
      offlineMode: true,
    })
    try {
      await wrapper.setProps({ modelValue: true })
      await flushPromises()
      expect(api).not.toHaveBeenCalled()
      expect(wrapper.findAll('.profile-links a')).toHaveLength(0)
      expect(wrapper.find('.profile-links button').text()).toContain('Log out')
    } finally {
      wrapper.unmount()
    }
  })

  it('runs manual update check and prompts native install when beforeinstallprompt fired', async () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true })
    const reg = Object.assign(new EventTarget(), {
      waiting: null,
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

    const promptFn = vi.fn<() => Promise<void>>(async () => undefined)
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: 'accepted' as const }),
    }))

    const { wrapper } = mountMenu({ signedIn: false, canNavigate: false, showMoney: false })
    try {
      const buttons = wrapper.findAll('.profile-pwa__action')
      expect(buttons[0]!.text()).toContain('Install app')
      expect(buttons[1]!.text()).toContain('Check for updates')

      await buttons[1]!.trigger('click')
      await flushPromises()
      expect(reg.update).toHaveBeenCalledTimes(1)
      expect(wrapper.get('.profile-pwa__status').text()).toBe('You have the latest version.')

      await buttons[0]!.trigger('click')
      await flushPromises()
      expect(promptFn).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('shows collapsible iOS Add to Home Screen instructions on iPhone Safari', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    )
    initPwa({ enableServiceWorker: false })

    const { wrapper } = mountMenu({ signedIn: false, canNavigate: false, showMoney: false })
    try {
      const iosBtn = wrapper.findAll('.profile-pwa__action')[0]!
      expect(iosBtn.text()).toContain('Add to Home Screen')
      expect(wrapper.find('.profile-pwa__note').exists()).toBe(false)

      await iosBtn.trigger('click')
      expect(wrapper.get('.profile-pwa__note').text()).toContain('Add to Home Screen')
    } finally {
      wrapper.unmount()
    }
  })
})
