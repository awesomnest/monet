import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import { useAuthStore } from '@/stores/auth'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const replaceMock = vi.fn<(to: unknown) => Promise<void>>()

vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))
vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: replaceMock }),
}))

import HomeView from '../HomeView.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

describe('HomeView', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    apiMock.mockReset()
    replaceMock.mockReset()
  })

  it('redirects CHILD users to upload immediately without calling money APIs', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'child-1', role: 'CHILD', locale: 'en', mustChangePassword: false }

    mount(HomeView, {
      global: {
        plugins: [i18n],
        stubs: { ReportingPage: { template: '<div />' }, RouterLink: { template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()

    expect(replaceMock).toHaveBeenCalledWith({ name: 'upload' })
    expect(apiMock).not.toHaveBeenCalled()
  })

  it('renders upcoming seasonal planning banner and allows dismissing it', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'adult-1', role: 'ADULT', locale: 'en', mustChangePassword: false }

    apiMock.mockImplementation((_method: unknown, path: unknown) => {
      if (path === '/receipts/batch/history') return Promise.resolve([])
      if (path === '/events/upcoming') {
        return Promise.resolve({
          items: [
            {
              seriesId: 'ser-xmas',
              suggestedName: 'Christmas 2026',
              existingEventId: null,
              existingEventName: null,
              targetDate: '2026-12-24T00:00:00.000Z',
              daysUntil: 27,
              leadDays: 45,
            },
          ],
        })
      }
      return Promise.resolve([])
    })

    const wrapper = mount(HomeView, {
      global: {
        plugins: [i18n],
        stubs: { ReportingPage: { template: '<div data-test="reporting" />' }, RouterLink: { template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Christmas 2026')
    await wrapper.get(`button[aria-label="${en.common.close}"]`).trigger('click')
    expect(wrapper.text()).not.toContain('Christmas 2026')
  })
})
