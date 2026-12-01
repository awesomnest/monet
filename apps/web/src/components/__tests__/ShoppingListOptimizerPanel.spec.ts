import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import ShoppingListOptimizerPanel from '../ShoppingListOptimizerPanel.vue'
import type { ShoppingOptimizationResult } from '@/api/shopping'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const sampleResult: ShoppingOptimizationResult = {
  listId: 'list-1',
  asOf: '2026-11-27',
  lookbackDays: 180,
  totalItemCount: 3,
  pricedItemCount: 2,
  unpricedItemIds: ['i3'],
  singleShopRanking: [
    {
      merchantId: 'm-lidl',
      merchantName: 'Lidl',
      coveredCount: 2,
      totalPricedCount: 2,
      coveragePct: '100.0',
      estimatedTotalEur: '7.50',
      deltaVsCheapestEur: '0.00',
      promoCount: 1,
      missingItemIds: [],
      lines: [],
    },
    {
      merchantId: 'm-tesco',
      merchantName: 'Tesco',
      coveredCount: 2,
      totalPricedCount: 2,
      coveragePct: '100.0',
      estimatedTotalEur: '8.90',
      deltaVsCheapestEur: '1.40',
      promoCount: 0,
      missingItemIds: [],
      lines: [],
    },
  ],
  bestSplitPlan: {
    coveredCount: 2,
    totalPricedCount: 2,
    estimatedTotalEur: '6.80',
    savingsVsBestSingleEur: '0.70',
    shops: [
      { merchantId: 'm-lidl', merchantName: 'Lidl', subtotalEur: '3.00', itemIds: ['i1'] },
      { merchantId: 'm-tesco', merchantName: 'Tesco', subtotalEur: '3.80', itemIds: ['i2'] },
    ],
  },
  itemBestPrices: [
    {
      itemId: 'i1',
      productId: 'p1',
      label: 'Butter 250g',
      quantity: '1',
      unit: 'KG',
      bestOffer: {
        merchantId: 'm-lidl',
        merchantName: 'Lidl',
        estimatedLineTotal: '2.19',
        unitPrice: '8.76',
        unit: 'KG',
        source: 'LEAFLET',
        observedOn: '2026-11-27',
        loyaltyProgram: 'Lidl Plus',
        validTo: '2026-12-03',
      },
      offers: [],
    },
  ],
}

describe('ShoppingListOptimizerPanel', () => {
  it('renders empty state and emits refresh when clicked', async () => {
    const wrapper = mount(ShoppingListOptimizerPanel, {
      props: { result: null, loading: false, error: '' },
      global: { plugins: [i18n] },
    })

    expect(wrapper.text()).toContain(en.shopping.optimizerEmpty)
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('refresh')).toHaveLength(1)
  })

  it('renders error alert and loading progress states', () => {
    const errWrap = mount(ShoppingListOptimizerPanel, {
      props: { result: null, loading: false, error: 'Network error' },
      global: { plugins: [i18n] },
    })
    expect(errWrap.get('[role="alert"]').text()).toBe('Network error')

    const loadWrap = mount(ShoppingListOptimizerPanel, {
      props: { result: null, loading: true, error: '' },
      global: { plugins: [i18n] },
    })
    expect(loadWrap.find('progress').exists()).toBe(true)
  })

  it('renders single-shop ranking, cheapest & promo badges, split plan, and leaflet loyalty tags', () => {
    const wrapper = mount(ShoppingListOptimizerPanel, {
      props: { result: sampleResult, loading: false, error: '' },
      global: { plugins: [i18n] },
    })

    const text = wrapper.text()
    expect(text).toContain('Lidl')
    expect(text).toContain('Tesco')
    expect(text).toContain(en.shopping.cheapest)
    expect(text).toContain('Lidl Plus')
    expect(text).toContain('Butter 250g')
    expect(wrapper.find('.split-banner').exists()).toBe(true)
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
  })
})
