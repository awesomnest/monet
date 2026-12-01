import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { AnalyticsReport } from '@/api/reporting'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import AnalyticsPanel from '../AnalyticsPanel.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const sampleAnalytics: AnalyticsReport = {
  asOf: '2026-11-27',
  financialHealth: {
    months: 12,
    totalIncomeEur: '24000.00',
    totalExpenseEur: '17160.00',
    totalSavedEur: '6840.00',
    averageSavingsRatePct: '28.5',
    liquidAssetsEur: '10500.00',
    avgMonthlyExpenseEur: '1400.00',
    emergencyRunwayMonths: '7.5',
    missingCurrencies: ['CZK'],
    series: [
      { month: '2026-10', incomeEur: '2000.00', expenseEur: '1400.00', netEur: '600.00', savingsRatePct: '30.0' },
      { month: '2026-11', incomeEur: '2000.00', expenseEur: '1460.00', netEur: '540.00', savingsRatePct: '27.0' },
    ],
  },
  shopBasket: {
    basketDays: 180,
    sharedItemCount: 5,
    cheapestMerchantId: 'm1',
    maxSavingsEur: '4.20',
    shops: [
      {
        merchantId: 'm1',
        merchantName: 'Lidl',
        basketTotalEur: '18.50',
        deltaVsCheapestEur: '0.00',
        deltaPctVsCheapest: '0.0',
        latestObservationDate: '2026-11-25',
      },
      {
        merchantId: 'm2',
        merchantName: 'Billa',
        basketTotalEur: '22.70',
        deltaVsCheapestEur: '4.20',
        deltaPctVsCheapest: '22.7',
        latestObservationDate: '2026-11-24',
      },
    ],
    items: [],
  },
  yoy: {
    prior: { from: '2025-01', to: '2025-11' },
    current: { from: '2026-01', to: '2026-11' },
    categories: [
      {
        categoryId: 'c1',
        nameEn: 'Groceries',
        nameSk: 'Potraviny',
        priorEur: '3000.00',
        currentEur: '3300.00',
        changeEur: '300.00',
        changePct: '10.0',
      },
    ],
    volumeVsPrice: {
      totalSpendDeltaEur: '300.00',
      totalPriceEffectEur: '200.00',
      totalVolumeEffectEur: '100.00',
      products: [],
    },
  },
}

describe('AnalyticsPanel', () => {
  beforeEach(() => apiMock.mockReset())

  it('renders financial health KPIs, missing currency warning, cross-shop basket ranking, and YoY categories', async () => {
    apiMock.mockResolvedValueOnce(sampleAnalytics)
    const wrapper = mount(AnalyticsPanel, {
      props: { persons: [{ id: 'p1', name: 'Alice' }] },
      global: {
        plugins: [i18n],
        stubs: {
          AsyncComponentWrapper: true,
          RouterLink: { template: '<a><slot /></a>' },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiPicker: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('28.5%')
    expect(text).toContain('CZK')
    expect(text).toContain('Lidl')
    expect(text).toContain('Billa')
    expect(text).toContain(en.reporting.analyticsView.cheapest)
    expect(text).toContain('Groceries')
    await vi.dynamicImportSettled()
    wrapper.unmount()
  })
})
