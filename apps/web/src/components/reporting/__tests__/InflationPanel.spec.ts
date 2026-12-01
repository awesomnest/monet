import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { InflationReport } from '@/api/reporting'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import InflationPanel from '../InflationPanel.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const sampleInflation: InflationReport = {
  preset: 'yoy',
  base: { from: '2025-09', to: '2025-11' },
  compare: { from: '2026-09', to: '2026-11' },
  summary: {
    inflationPct: '6.4',
    indexValue: '106.4',
    matchedProductCount: 14,
    baseBasketSpendEur: '225.00',
    compareBasketSpendEur: '240.00',
    totalMappedCompareSpendEur: '300.00',
    coveragePct: '80.0',
  },
  series: [
    { month: '2026-10', indexValue: '104.2', inflationPct: '4.2', observedProductCount: 10 },
    { month: '2026-11', indexValue: '106.4', inflationPct: '6.4', observedProductCount: 14 },
  ],
  categories: [
    {
      categoryId: 'c1',
      nameEn: 'Dairy',
      nameSk: 'Mliečne',
      inflationPct: '8.5',
      matchedProductCount: 4,
      baseSpendEur: '73.00',
      compareSpendEur: '80.00',
    },
  ],
  topDrivers: [
    {
      productId: 'p1',
      productName: 'Butter',
      brandName: 'Rajo',
      categoryId: 'c1',
      categoryNameEn: 'Dairy',
      categoryNameSk: 'Mliečne',
      unit: 'KG',
      baseUnitPrice: '8.0000',
      compareUnitPrice: '9.6000',
      changePct: '20.0',
      weightPct: '10.0',
      weightedContributionPct: '2.0',
      baseSpendEur: '20.00',
      compareSpendEur: '25.00',
    },
  ],
  topDrops: [],
}

describe('InflationPanel', () => {
  beforeEach(() => apiMock.mockReset())

  it('renders personal inflation KPIs, drivers, and lets the user pick a month chip', async () => {
    apiMock.mockResolvedValueOnce(sampleInflation)
    const wrapper = mount(InflationPanel, {
      props: { categories: [], merchants: [{ id: 'm1', name: 'Lidl' }] },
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

    expect(wrapper.text()).toContain('+6.4%')
    expect(wrapper.text()).toContain('106.4')
    expect(wrapper.text()).toContain('Rajo · Butter')
    expect(wrapper.text()).toContain('Dairy')

    const chips = wrapper.findAll('.inf-month-chip')
    expect(chips).toHaveLength(2)
    await chips[0]!.trigger('click')
    expect(wrapper.get('.inf-selection').text()).toContain('104.2')
    await vi.dynamicImportSettled()
    wrapper.unmount()
  })

  it('renders empty notice when there are no matched products across periods', async () => {
    apiMock.mockResolvedValueOnce({
      ...sampleInflation,
      summary: { ...sampleInflation.summary, inflationPct: null, indexValue: null, matchedProductCount: 0 },
      series: [],
      categories: [],
      topDrivers: [],
      topDrops: [],
    })
    const wrapper = mount(InflationPanel, {
      props: { categories: [], merchants: [] },
      global: {
        plugins: [i18n],
        stubs: {
          AsyncComponentWrapper: true,
          RouterLink: { template: '<a><slot /></a>' },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain(en.reporting.inflationView.noMatches)
    await vi.dynamicImportSettled()
    wrapper.unmount()
  })
})
