import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { BudgetPeriodResponse } from '@/api/budgets'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const fetchBudgetsMock = vi.fn<(...args: unknown[]) => Promise<BudgetPeriodResponse>>()
const fetchOverviewMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const fetchAveragesMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))
vi.mock('@/api/budgets', () => ({
  BUDGET_CADENCES: ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const,
  fetchBudgets: (...args: unknown[]) => fetchBudgetsMock(...args),
  fetchBudgetsOverview: (...args: unknown[]) => fetchOverviewMock(...args),
  fetchBudgetAverages: (...args: unknown[]) => fetchAveragesMock(...args),
  createBudget: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  updateBudget: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  deleteBudget: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}))

import BudgetsView from '../BudgetsView.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

describe('BudgetsView', () => {
  beforeEach(() => {
    apiMock.mockReset()
    fetchBudgetsMock.mockReset()
    fetchOverviewMock.mockReset()
    fetchAveragesMock.mockReset()
    apiMock.mockResolvedValue([
      { id: 'c1', nameEn: 'Groceries', nameSk: 'Potraviny', parentId: null, deletedAt: null },
      { id: 'c2', nameEn: 'Dining', nameSk: 'Stravovanie', parentId: null, deletedAt: null },
    ])
    fetchAveragesMock.mockResolvedValue({ cadence: 'MONTHLY', periodsCount: 3, overallAvgEur: '600.00', byCategory: [] })
  })

  it('loads monthly budgets, renders on-track and over-budget categories, and filters attention-only', async () => {
    fetchBudgetsMock.mockResolvedValue({
      cadence: 'MONTHLY',
      period: '2026-11',
      month: '2026-11',
      from: '2026-11-01',
      to: '2026-11-30',
      pace: { elapsedDays: 27, totalDays: 30, elapsedPct: '90.0' },
      overall: null,
      householdSpentEur: '500.00',
      summary: {
        budgetedEur: '600.00',
        spentEur: '500.00',
        remainingEur: '100.00',
        onTrackCount: 1,
        nearLimitCount: 0,
        overBudgetCount: 1,
        totalCount: 2,
      },
      items: [
        {
          id: 'b1',
          cadence: 'MONTHLY',
          period: '2026-11',
          month: '2026-11',
          startsOn: '2026-11-01',
          endsOn: null,
          isRecurring: true,
          isOverride: false,
          recurringLimitEur: '400.00',
          categoryId: 'c1',
          category: { nameEn: 'Groceries', nameSk: 'Potraviny', parentId: null, deletedAt: null },
          includesChildren: true,
          coveredByParentBudget: false,
          parentBudgetCategoryName: null,
          limitEur: '400.00',
          spentEur: '450.00',
          remainingEur: '-50.00',
          utilizationPct: '112.5',
          status: 'OVER_BUDGET',
          updatedAt: '2026-11-27T10:00:00.000Z',
        },
        {
          id: 'b2',
          cadence: 'MONTHLY',
          period: '2026-11',
          month: '2026-11',
          startsOn: '2026-11-01',
          endsOn: null,
          isRecurring: false,
          isOverride: false,
          recurringLimitEur: null,
          categoryId: 'c2',
          category: { nameEn: 'Dining', nameSk: 'Stravovanie', parentId: null, deletedAt: null },
          includesChildren: true,
          coveredByParentBudget: false,
          parentBudgetCategoryName: null,
          limitEur: '200.00',
          spentEur: '50.00',
          remainingEur: '150.00',
          utilizationPct: '25.0',
          status: 'ON_TRACK',
          updatedAt: '2026-11-27T10:00:00.000Z',
        },
      ],
      unbudgeted: [],
    })

    const wrapper = mount(BudgetsView, {
      global: {
        plugins: [i18n],
        stubs: {
          BudgetEditorDialog: { template: '<div />' },
          BudgetPeriodBar: { template: '<div />' },
          UiDialog: { template: '<div v-if="modelValue"><slot /></div>', props: ['modelValue'] },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Groceries')
    expect(wrapper.text()).toContain('Dining')

    const attentionBtn = wrapper.findAll('button').find((b) => b.text().includes(en.budgets.attentionOnly))
    expect(attentionBtn).toBeDefined()
    await attentionBtn!.trigger('click')
    expect(wrapper.text()).toContain('Groceries')
    expect(wrapper.text()).not.toContain('Dining')
  })
})
