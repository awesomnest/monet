import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import { useAuthStore } from '@/stores/auth'
import LeafletsPanel from '../LeafletsPanel.vue'

const apiMock = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: [string, string, unknown?]) => apiMock(...args),
}))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

describe('LeafletsPanel', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    apiMock.mockReset()
  })

  it('displays active promotional offers with loyalty, shopping-list match, and bargain badges', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-1', role: 'ADMIN', locale: 'en', mustChangePassword: false }

    apiMock.mockImplementation(async (method, path) => {
      if (method === 'GET' && path.startsWith('/leaflets/offers')) {
        return {
          asOf: '2026-04-12',
          feedConfigured: true,
          items: [
            {
              id: 'o-1',
              merchantId: 'm-1',
              merchantName: 'Tesco',
              productId: 'p-1',
              productName: 'Maslo',
              productVariantId: null,
              variantName: null,
              rawTitle: 'Maslo 250g akcia',
              promoPrice: '1.99',
              regularPrice: '3.49',
              quantity: '1',
              unit: null,
              sizeAmount: '0.250',
              sizeUnit: 'KG',
              normalizedUnit: 'KG',
              normalizedUnitPrice: '7.9600',
              loyaltyProgram: 'Clubcard',
              validFrom: '2026-04-10',
              validTo: '2026-04-16',
              source: 'MANUAL',
              externalKey: null,
              matchingListNames: ['Vianoce 2026'],
              hitsMinPriceAlert: true,
              createdAt: '2026-04-10T00:00:00.000Z',
              updatedAt: '2026-04-10T00:00:00.000Z',
            },
          ],
        }
      }
      if (method === 'GET' && path === '/leaflets/merchants') {
        return [{ id: 'm-1', name: 'Tesco' }]
      }
      return []
    })

    const wrapper = mount(LeafletsPanel, {
      props: { products: [] },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Tesco')
    expect(wrapper.text()).toContain('Clubcard')
    expect(wrapper.text()).toContain('Maslo 250g akcia')
    expect(wrapper.text()).toContain('Vianoce 2026')
    expect(wrapper.text()).toContain('Target bargain')
    expect(wrapper.text()).toContain('Sync feed')
  })
})
