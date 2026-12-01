import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { PriceAlertRule, PriceAlertTriggersPage } from '@/api/priceAlerts'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import PriceAlertsPanel from '../PriceAlertsPanel.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const sampleRule: PriceAlertRule = {
  id: 'rule-1',
  kind: 'MAX_PRICE',
  productId: 'p1',
  categoryId: null,
  unit: 'KG',
  targetUnitPrice: '9.0000',
  thresholdPercent: null,
  direction: null,
  isActive: true,
  createdAt: '2026-11-27T10:00:00.000Z',
  updatedAt: '2026-11-27T10:00:00.000Z',
  product: { id: 'p1', name: 'Butter', brandName: 'Rajo', defaultUnit: 'KG' },
  category: null,
}

const sampleTriggers: PriceAlertTriggersPage = {
  items: [
    {
      id: 'tr-1',
      status: 'OPEN',
      createdAt: '2026-11-27T10:00:00.000Z',
      resolvedAt: null,
      receiptId: 'r1',
      receiptItemId: 'ri1',
      productId: 'p1',
      productName: 'Butter',
      brandName: 'Rajo',
      merchantName: 'Tesco',
      occurredOn: '2026-11-26',
      ruleId: 'rule-1',
      ruleKind: 'MAX_PRICE',
      direction: null,
      thresholdPercent: null,
      unit: 'KG',
      unitPrice: '10.5000',
      targetUnitPrice: '9.0000',
      medianUnitPrice: null,
    },
  ],
  total: 1,
  page: 1,
  pageSize: 20,
  totalPages: 1,
}

describe('PriceAlertsPanel', () => {
  beforeEach(() => apiMock.mockReset())

  it('loads rules and triggers, and supports pausing and deleting a rule', async () => {
    apiMock.mockImplementation((method: unknown, path: unknown) => {
      if (method === 'GET' && path === '/price-alerts/rules') return Promise.resolve([sampleRule])
      if (method === 'GET' && String(path).startsWith('/products')) return Promise.resolve({ items: [] })
      if (method === 'GET' && String(path).startsWith('/price-alerts/triggers')) return Promise.resolve(sampleTriggers)
      if (method === 'PUT') return Promise.resolve({ ...sampleRule, isActive: false })
      if (method === 'DELETE') return Promise.resolve(undefined)
      return Promise.resolve({})
    })

    const wrapper = mount(PriceAlertsPanel, {
      props: { categories: [] },
      global: {
        plugins: [i18n],
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          PriceAlertRuleDialog: { template: '<div />' },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiPagination: { template: '<div />' },
        },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Rajo · Butter')
    expect(wrapper.text()).toContain('Tesco')

    const pauseBtn = wrapper.findAll('button').find((b) => b.text().trim() === en.priceAlerts.pause)
    expect(pauseBtn).toBeDefined()
    await pauseBtn!.trigger('click')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('PUT', '/price-alerts/rules/rule-1', {
      isActive: false,
      updatedAt: sampleRule.updatedAt,
    })

    const deleteBtn = wrapper.get(`button[aria-label="${en.common.delete}"]`)
    await deleteBtn.trigger('click')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('DELETE', expect.stringContaining('/price-alerts/rules/rule-1?updatedAt='))
  })
})
