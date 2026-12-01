import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import type { Account, Transaction } from '@/api/types'
import en from '@/i18n/en'
import LedgerList from '../LedgerList.vue'

const account: Account = {
  id: 'acc-1', name: 'Checking', type: 'BANK', currency: 'EUR',
  openingBalance: '0.00', openingDate: '2026-01-01', ownerPersonId: null,
  archived: false, balance: '100.00', updatedAt: '2026-01-01T00:00:00Z',
}

const baseTx: Transaction = {
  id: 'tx-1', type: 'EXPENSE', accountId: 'acc-1', toAccountId: null,
  amount: '12.50', accountAmount: '12.50', toAmount: null, currency: 'EUR', amountEur: '12.50',
  conversionMode: null, exchangeRate: null, exchangeRateDate: null, estimatedRate: false,
  occurredOn: '2026-03-15', updatedAt: '2026-03-15T12:00:00Z',
  description: 'Lidl', categoryId: null, receiptId: null, receiptStatus: null,
  eventId: null, eventName: null, tags: [], beneficiaryId: null, deleted: false,
}

function render(items: Transaction[]) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  return mount(LedgerList, {
    props: {
      items,
      page: 1,
      pageSize: 25,
      total: items.length,
      ascending: false,
      loading: false,
      accountFor: (id) => (id === account.id ? account : undefined),
      accountLabel: () => account.name,
      categoryLabel: () => '—',
    },
    global: { plugins: [i18n] },
  })
}

describe('LedgerList receipt indicators', () => {
  it('shows a receipt icon and review badge for receipt-backed expenses under review', () => {
    const wrapper = render([
      { ...baseTx, id: 'tx-receipt', receiptId: 'rec-1', receiptStatus: 'NEEDS_REVIEW' },
    ])
    const row = wrapper.get('tbody tr')
    expect(row.find('.entry-receipt-icon').exists()).toBe(true)
    expect(row.text()).toContain(en.receipts.statuses.NEEDS_REVIEW)
  })

  it('shows a receipt icon without a warning badge for processed receipts', () => {
    const wrapper = render([
      { ...baseTx, id: 'tx-processed', receiptId: 'rec-2', receiptStatus: 'PROCESSED' },
    ])
    const row = wrapper.get('tbody tr')
    expect(row.find('.entry-receipt-icon').exists()).toBe(true)
    expect(row.text()).not.toContain(en.receipts.statuses.NEEDS_REVIEW)
  })

  it('omits receipt indicators for manual or redacted transactions', () => {
    const wrapper = render([
      { ...baseTx, id: 'tx-manual', receiptId: null, receiptStatus: null },
      { ...baseTx, id: 'tx-redacted', redacted: true, receiptId: 'rec-3', receiptStatus: 'NEEDS_REVIEW' },
    ])
    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.find('.entry-receipt-icon').exists()).toBe(false)
    expect(rows[1]!.find('.entry-receipt-icon').exists()).toBe(false)
    expect(rows[1]!.text()).not.toContain(en.receipts.statuses.NEEDS_REVIEW)
  })
})
