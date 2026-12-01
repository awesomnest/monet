import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { NetWorthReport } from '@/api/reporting'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import NetWorthPanel from '../NetWorthPanel.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const sampleNetWorth: NetWorthReport = {
  period: { from: '2026-06', to: '2026-11' },
  current: {
    date: '2026-11-27',
    assetsEur: '15000.00',
    liabilitiesEur: '4000.00',
    netWorthEur: '11000.00',
    liquidEur: '5000.00',
    investmentsEur: '10000.00',
    creditCardsEur: '0.00',
    loansEur: '4000.00',
    unrealizedGainEur: '500.00',
    missingCurrencies: ['USD'],
    accounts: [
      {
        id: 'a1',
        name: 'Checking',
        type: 'BANK',
        currency: 'EUR',
        archived: false,
        balance: '5000.00',
        balanceEur: '5000.00',
        investedAmount: null,
        unrealizedGain: null,
        loan: null,
      },
      {
        id: 'a2',
        name: 'Car Loan',
        type: 'LOAN',
        currency: 'EUR',
        archived: false,
        balance: '-4000.00',
        balanceEur: '-4000.00',
        investedAmount: null,
        unrealizedGain: null,
        loan: { lenderName: 'VUB', originalPrincipal: '10000.00', interestRatePct: '4.5', maturityDate: '2029-01-01', monthlyPayment: '300.00' },
      },
    ],
  },
  series: [
    {
      month: '2026-10',
      date: '2026-10-31',
      assetsEur: '14000.00',
      liabilitiesEur: '4500.00',
      netWorthEur: '9500.00',
      liquidEur: '4000.00',
      investmentsEur: '10000.00',
      creditCardsEur: '0.00',
      loansEur: '4500.00',
      unrealizedGainEur: '400.00',
      missingCurrencies: [],
    },
    {
      month: '2026-11',
      date: '2026-11-27',
      assetsEur: '15000.00',
      liabilitiesEur: '4000.00',
      netWorthEur: '11000.00',
      liquidEur: '5000.00',
      investmentsEur: '10000.00',
      creditCardsEur: '0.00',
      loansEur: '4000.00',
      unrealizedGainEur: '500.00',
      missingCurrencies: [],
    },
  ],
}

describe('NetWorthPanel', () => {
  beforeEach(() => apiMock.mockReset())

  it('renders KPIs, missing currency warning, and grouped account breakdown', async () => {
    apiMock.mockResolvedValueOnce(sampleNetWorth)
    const wrapper = mount(NetWorthPanel, {
      props: { persons: [{ id: 'p1', name: 'Alice' }] },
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

    expect(apiMock).toHaveBeenCalledWith('GET', expect.stringMatching(/^\/reports\/net-worth\?/))
    expect(wrapper.text()).toContain('USD')
    expect(wrapper.text()).toContain('Checking')
    expect(wrapper.text()).toContain('Car Loan')
    expect(wrapper.text()).toContain('60%')
    await vi.dynamicImportSettled()
    wrapper.unmount()
  })

  it('shows error banner and retries on reload click', async () => {
    apiMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(sampleNetWorth)
    const wrapper = mount(NetWorthPanel, {
      props: { persons: [] },
      global: {
        plugins: [i18n],
        stubs: {
          AsyncComponentWrapper: true,
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)

    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('Checking')
    await vi.dynamicImportSettled()
    wrapper.unmount()
  })
})
