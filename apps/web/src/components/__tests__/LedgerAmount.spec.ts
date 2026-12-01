import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import type { Transaction } from '@/api/types'
import en from '@/i18n/en'
import LedgerAmount from '../LedgerAmount.vue'

const transfer: Transaction = {
  id: 'transfer', type: 'TRANSFER', accountId: 'bank', toAccountId: 'cash',
  amount: '12.30', accountAmount: '12.30', toAmount: '14.50', currency: 'EUR', amountEur: '12.30',
  conversionMode: 'BANK', exchangeRate: null, exchangeRateDate: null, estimatedRate: false,
  occurredOn: '2026-11-21', updatedAt: '2026-11-22T12:00:00Z',
  description: null, categoryId: null, receiptId: null, eventId: null, eventName: null, tags: [], beneficiaryId: null, deleted: false,
}

function render(entry: Transaction) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  return mount(LedgerAmount, {
    props: { entry, accountCurrency: 'EUR', destinationCurrency: 'USD' },
    global: { plugins: [i18n] },
  })
}

describe('ledger transfer amounts', () => {
  it('shows both exact amounts on a readable cross-currency transfer', () => {
    const wrapper = render(transfer)
    expect(wrapper.get('strong').text()).toBe('€12.30')
    expect(wrapper.get('small').text()).toBe('Received US$14.50')
  })

  it('shows only the signed visible posting on a redacted transfer', () => {
    const entry: Transaction = { ...transfer, redacted: true, direction: 'IN', currency: 'USD', amount: '14.50' }
    const wrapper = render(entry)
    expect(wrapper.text()).toBe('+US$14.50')
    expect(wrapper.find('small').exists()).toBe(false)
  })
})
