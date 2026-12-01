import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { PredictionsReport } from '@/api/reporting'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import PredictionsPanel from '../PredictionsPanel.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const samplePredictions: PredictionsReport = {
  asOf: '2026-11-15',
  methodology: {
    trailingMonthsUsed: 2,
    detectedRecurringCount: 1,
    loanObligationsCount: 0,
    limitedHistory: true,
  },
  currentMonth: {
    month: '2026-11',
    elapsedDays: 15,
    remainingDays: 15,
    daysInMonth: 30,
    actualMtdExpenseEur: '620.00',
    actualMtdIncomeEur: '2400.00',
    upcomingRecurringEur: '350.00',
    projectedVariableRemainingEur: '400.00',
    projectedExpenseEur: '1370.00',
    projectedIncomeEur: '2400.00',
    projectedNetEur: '1030.00',
  },
  budgetWatch: [
    {
      categoryId: 'cat-1',
      nameEn: 'Groceries',
      nameSk: 'Potraviny',
      limitEur: '500.00',
      actualMtdEur: '320.00',
      projectedMonthEndEur: '580.00',
      projectedUtilizationPct: '116',
      status: 'OVER_BUDGET',
    },
  ],
  recurring: [
    {
      key: 'rec-1',
      label: 'Internet Fiber',
      source: 'DETECTED',
      categoryId: 'cat-util',
      categoryNameEn: 'Utilities',
      categoryNameSk: 'Energie',
      occurrences: 3,
      expectedDay: 20,
      expectedAmountEur: '29.90',
      paidThisMonth: false,
    },
  ],
  forecast: [
    {
      month: '2026-12',
      expectedIncomeEur: '2400.00',
      expectedExpenseEur: '1400.00',
      expectedNetEur: '1000.00',
      lowExpenseEur: '1250.00',
      highExpenseEur: '1550.00',
    },
  ],
}

describe('PredictionsPanel', () => {
  beforeEach(() => apiMock.mockReset())

  it('renders limited-history notice, KPIs, budget watch status, recurring bills, and forecast rows', async () => {
    apiMock.mockResolvedValueOnce(samplePredictions)
    const wrapper = mount(PredictionsPanel, {
      props: { accounts: [{ id: 'a1', name: 'Main Bank', currency: 'EUR' }] },
      global: {
        plugins: [i18n],
        stubs: {
          AsyncComponentWrapper: true,
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiPicker: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Groceries')
    expect(wrapper.text()).toContain('116%')
    expect(wrapper.text()).toContain('Internet Fiber')
    expect(wrapper.find('.deficit').exists()).toBe(true)
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    await vi.dynamicImportSettled()
    wrapper.unmount()
  })
})
