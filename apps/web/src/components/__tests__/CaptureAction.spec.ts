import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import CaptureAction from '@/components/CaptureAction.vue'
import en from '@/i18n/en'
import { useAuthStore } from '@/stores/auth'

const pushMock = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined)
const replaceMock = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined)
const routeState = { name: 'home', query: {} as Record<string, unknown> }

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push: pushMock, replace: replaceMock }),
}))

function mountFab(role: 'ADULT' | 'CHILD' = 'ADULT') {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore()
  auth.user = { id: 'u1', role, locale: 'en', mustChangePassword: false }
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  return mount(CaptureAction, {
    global: {
      plugins: [pinia, i18n],
      stubs: {
        UiDialog: {
          props: ['modelValue', 'title'],
          template: '<div v-if="modelValue" data-testid="quick-menu"><slot /></div>',
        },
        RouterLink: {
          props: ['to'],
          template: '<a><slot /></a>',
        },
      },
    },
  })
}

describe('CaptureAction FAB tap-to-scan & hold-for-menu', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    pushMock.mockClear()
    replaceMock.mockClear()
    routeState.name = 'home'
    routeState.query = {}
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('navigates straight to camera QR scanner on single tap/click', async () => {
    const wrapper = mountFab('ADULT')
    try {
      await wrapper.get('button.capture-action').trigger('click')
      expect(pushMock).toHaveBeenCalledWith({ name: 'upload', query: { camera: '1' } })
      expect(wrapper.find('[data-testid="quick-menu"]').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('dispatches monet:open-scanner when already on upload route', async () => {
    routeState.name = 'upload'
    const events: string[] = []
    const handler = () => events.push('open')
    window.addEventListener('monet:open-scanner', handler)
    const wrapper = mountFab('ADULT')
    try {
      await wrapper.get('button.capture-action').trigger('click')
      expect(events).toEqual(['open'])
      expect(replaceMock).toHaveBeenCalledWith({ name: 'upload', query: { camera: '1' } })
    } finally {
      window.removeEventListener('monet:open-scanner', handler)
      wrapper.unmount()
    }
  })

  it('opens quick-add menu when holding the + button and suppresses tap navigation', async () => {
    const wrapper = mountFab('ADULT')
    try {
      const btn = wrapper.get('button.capture-action')
      await btn.trigger('pointerdown', { button: 0, clientX: 10, clientY: 10 })
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(wrapper.find('[data-testid="quick-menu"]').exists()).toBe(true)
      expect(wrapper.text()).toContain('Add transaction')

      await btn.trigger('pointerup')
      await btn.trigger('click')
      expect(pushMock).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('hides Add transaction in hold menu for CHILD users', async () => {
    const wrapper = mountFab('CHILD')
    try {
      const btn = wrapper.get('button.capture-action')
      await btn.trigger('contextmenu')
      await flushPromises()
      expect(wrapper.find('[data-testid="quick-menu"]').exists()).toBe(true)
      expect(wrapper.text()).not.toContain('Add transaction')
    } finally {
      wrapper.unmount()
    }
  })
})
