import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import { useAuthStore } from '@/stores/auth'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import AccountsView from '../AccountsView.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

describe('AccountsView', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    apiMock.mockReset()
  })

  it('renders bank, credit card, and loan accounts with owed/payoff status and admin recovery', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'admin-1', role: 'ADMIN', locale: 'en', mustChangePassword: false }

    apiMock.mockImplementation((_method: unknown, path: unknown) => {
      if (path === '/accounts') {
        return Promise.resolve([
          {
            id: 'a1',
            name: 'Main Bank',
            type: 'BANK',
            currency: 'EUR',
            openingBalance: '1000.00',
            openingDate: '2026-01-01',
            balance: '1250.00',
            archived: false,
            access: 'WRITE',
            ownerPersonIds: ['p1'],
            othersAccess: 'WRITE',
            defaultAffectsBalance: true,
          },
          {
            id: 'a2',
            name: 'Visa Card',
            type: 'CREDIT_CARD',
            currency: 'EUR',
            openingBalance: '0.00',
            openingDate: '2026-01-01',
            balance: '-240.00',
            archived: false,
            access: 'WRITE',
            ownerPersonIds: ['p1'],
            othersAccess: 'WRITE',
            defaultAffectsBalance: true,
          },
          {
            id: 'a3',
            name: 'Mortgage',
            type: 'LOAN',
            currency: 'EUR',
            openingBalance: '-100000.00',
            openingDate: '2024-01-01',
            balance: '-80000.00',
            archived: false,
            access: 'WRITE',
            ownerPersonIds: ['p1'],
            othersAccess: 'WRITE',
            defaultAffectsBalance: true,
            loan: { lenderName: 'SLSP', originalPrincipal: '100000.00', interestRatePct: '3.8', maturityDate: '2044-01-01', monthlyPayment: '520.00' },
          },
        ])
      }
      if (path === '/persons') return Promise.resolve([{ id: 'p1', name: 'Alice', userId: 'admin-1', isActive: true }])
      if (path === '/accounts/owner-options') return Promise.resolve([{ id: 'p1', name: 'Alice', userId: 'admin-1' }])
      if (path === '/accounts/recovery') return Promise.resolve([])
      return Promise.resolve([])
    })

    const wrapper = mount(AccountsView, {
      global: {
        plugins: [i18n],
        stubs: {
          AccountBalanceDialog: { template: '<div />' },
          AccountIncomeSources: { template: '<div />' },
          AccountPaymentInstruments: { template: '<div />' },
          CreditCardPaymentDialog: { template: '<div />' },
          LoanPaymentDialog: { template: '<div />' },
          StatementImportDialog: { template: '<div />' },
          UiDialog: { template: '<div v-if="modelValue"><slot /></div>', props: ['modelValue'] },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiPicker: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiMultiPicker: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('Main Bank')
    expect(text).toContain('Visa Card')
    expect(text).toContain('Mortgage')
    expect(text).toContain('SLSP')
    expect(text).toContain('20%')
  })
})
