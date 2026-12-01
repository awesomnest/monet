import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import type { MonthComparison as ComparisonData } from '@/api/reporting'
import en from '@/i18n/en'
import MonthComparison from '../reporting/MonthComparison.vue'

const previous = { month: '2026-09', from: '2026-09-01', to: '2026-09-30' }
const current = { month: '2026-10', from: '2026-10-01', to: '2026-10-31' }

function render(data: ComparisonData, drilldown = false) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  return mount(MonthComparison, { props: { data, drilldown }, global: { plugins: [i18n] } })
}

describe('month comparisons', () => {
  it('selects duplicate labels by ID and shows exact amounts on both sides', async () => {
    const wrapper = render({
      grouping: 'incomeSource', groupId: null, previous, current,
      totals: { previousEur: '150.00', currentEur: '155.01', changeEur: '5.01' },
      rows: [
        { id: 'first', nameEn: 'Salary', nameSk: 'Mzda', previousEur: '100.00', currentEur: '155.01', changeEur: '55.01', archived: false },
        { id: 'second', nameEn: 'Salary', nameSk: 'Mzda', previousEur: '50.00', currentEur: '0.00', changeEur: '-50.00', archived: true },
      ],
    })
    const [before, after] = wrapper.findAll('tbody button')
    expect(wrapper.get('.window-head').text()).toContain('1 Oct – 31 Oct')
    await before!.trigger('focus')
    expect(wrapper.get('[role="status"]').text()).toContain('+€55.01')
    await wrapper.findAll('svg path')[1]!.trigger('click')
    expect(before!.attributes('aria-pressed')).toBe('false')
    expect(after!.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[role="status"]').text()).toContain('€50.00 → €0.00')
    expect(wrapper.get('[role="status"]').text()).toContain('-€50.00')
    expect(after!.get('small').text()).toBe('archived')
    wrapper.unmount()
  })

  it('drills into the uncategorized receipt allocation', async () => {
    const wrapper = render({
      grouping: 'receiptCategory', groupId: null, previous, current,
      totals: { previousEur: '0.00', currentEur: '10.10', changeEur: '10.10' },
      rows: [{ id: null, nameEn: null, nameSk: null, previousEur: '0.00', currentEur: '10.10', changeEur: '10.10', archived: false }],
    }, true)
    await wrapper.get('tbody button').trigger('click')
    await wrapper.get('.drill-button').trigger('click')
    expect(wrapper.emitted('drill')).toEqual([['uncategorized', 'Uncategorized']])
    wrapper.unmount()
  })
})
