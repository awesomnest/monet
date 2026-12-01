import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { ProductPriceHistory } from '@/api/types'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import ProductPricesView from '../ProductPricesView.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const sampleHistory: ProductPriceHistory = {
  product: { id: 'p1', name: 'Butter', brand: { id: 'b1', name: 'Rajo', updatedAt: '2026-11-20T10:00:00.000Z' } },
  comparison: [
    {
      id: 'obs-1',
      receiptId: 'r1',
      occurredOn: '2026-11-20',
      merchant: { id: 'm1', name: 'Lidl' },
      variant: '250g',
      shelfUnitPrice: '2.1900',
      normalizedUnit: 'KG',
      normalizedUnitPrice: '8.7600',
    },
  ],
  items: [
    {
      id: 'obs-1',
      receiptId: 'r1',
      occurredOn: '2026-11-20',
      merchant: { id: 'm1', name: 'Lidl' },
      variant: '250g',
      shelfUnitPrice: '2.1900',
      normalizedUnit: 'KG',
      normalizedUnitPrice: '8.7600',
    },
  ],
  page: 1,
  pageSize: 20,
  total: 1,
  totalPages: 1,
}

describe('ProductPricesView', () => {
  beforeEach(() => apiMock.mockReset())

  it('loads product price history, renders shop comparison, and opens price alert dialog', async () => {
    apiMock.mockResolvedValueOnce(sampleHistory)
    const wrapper = mount(ProductPricesView, {
      props: { id: 'p1' },
      global: {
        plugins: [i18n],
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          AsyncComponentWrapper: true,
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiPagination: { template: '<div />' },
          PriceAlertRuleDialog: {
            template: '<div data-test="alert-dialog" :data-open="modelValue" />',
            props: ['modelValue', 'fixedProduct'],
          },
        },
      },
    })
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('GET', '/products/p1/price-history?page=1')
    expect(wrapper.text()).toContain('Rajo')
    expect(wrapper.text()).toContain('Butter')
    expect(wrapper.text()).toContain('Lidl')

    const alertBtn = wrapper.findAll('button').find((b) => b.text().includes(en.priceAlerts.setForProduct))!
    await alertBtn.trigger('click')
    expect(wrapper.get('[data-test="alert-dialog"]').attributes('data-open')).toBe('true')
    await vi.dynamicImportSettled()
    wrapper.unmount()
  })
})
