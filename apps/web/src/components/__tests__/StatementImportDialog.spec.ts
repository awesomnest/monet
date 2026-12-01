import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { Account } from '@/api/types'
import type { StatementPreview } from '@/api/statementImport'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const previewMock = vi.fn<(...args: unknown[]) => Promise<StatementPreview>>()
const commitMock = vi.fn<(...args: unknown[]) => Promise<{ importedCount: number; skippedDuplicates: number; balanceAdjusted: boolean }>>()
const listCardsMock = vi.fn<(...args: unknown[]) => Promise<{ items: unknown[] }>>()

vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))
vi.mock('@/api/statementImport', () => ({
  STATEMENT_PRESETS: ['AUTO', 'SLSP_GEORGE', 'REVOLUT', 'GENERIC'] as const,
  previewStatementCsv: (...args: unknown[]) => previewMock(...args),
  commitStatementImport: (...args: unknown[]) => commitMock(...args),
}))
vi.mock('@/api/paymentInstruments', () => ({
  listAccountPaymentInstruments: (...args: unknown[]) => listCardsMock(...args),
}))

import StatementImportDialog from '../StatementImportDialog.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const accounts: Account[] = [
  {
    id: 'acc-1',
    name: 'Main Bank',
    type: 'BANK',
    currency: 'EUR',
    openingBalance: '100.00',
    openingDate: '2026-01-01',
    balance: '100.00',
    ownerPersonId: 'p1',
    archived: false,
    access: 'WRITE',
    defaultAffectsBalance: true,
    updatedAt: '2026-11-27T10:00:00.000Z',
  },
  {
    id: 'acc-ro',
    name: 'Read Only',
    type: 'BANK',
    currency: 'EUR',
    openingBalance: '50.00',
    openingDate: '2026-01-01',
    balance: '50.00',
    ownerPersonId: 'p1',
    archived: false,
    access: 'READ',
    defaultAffectsBalance: true,
    updatedAt: '2026-11-27T10:00:00.000Z',
  },
]

describe('StatementImportDialog', () => {
  beforeEach(() => {
    apiMock.mockReset()
    previewMock.mockReset()
    commitMock.mockReset()
    listCardsMock.mockReset()
    apiMock.mockResolvedValue([])
    listCardsMock.mockResolvedValue({ items: [] })
  })

  it('previews uploaded CSV, auto-selects only NEW matching-currency rows, and commits selected rows', async () => {
    previewMock.mockResolvedValueOnce({
      account: { id: 'acc-1', name: 'Main Bank', currency: 'EUR', openingDate: '2026-01-01', defaultAffectsBalance: true },
      detectedPreset: 'SLSP_GEORGE',
      delimiter: ';',
      headers: ['Date', 'Amount', 'Description'],
      mapping: { delimiter: ';', dateColumn: 0, amountColumn: 1, descriptionColumn: 2 },
      summary: { totalRows: 2, newCount: 1, matchedCount: 1, skippedCount: 0, currencyMismatchCount: 0 },
      closingBalance: null,
      rows: [
        {
          rowNumber: 2,
          occurredOn: '2026-11-20',
          type: 'EXPENSE',
          amount: '15.40',
          currency: 'EUR',
          description: 'Grocery Store',
          balanceAfter: null,
          status: 'NEW',
          skipReason: null,
          match: null,
          currencyMismatch: false,
        },
        {
          rowNumber: 3,
          occurredOn: '2026-11-19',
          type: 'EXPENSE',
          amount: '9.00',
          currency: 'EUR',
          description: 'Already Imported',
          balanceAfter: null,
          status: 'MATCHED',
          skipReason: null,
          match: null,
          currencyMismatch: false,
        },
      ],
    })
    commitMock.mockResolvedValueOnce({ importedCount: 1, skippedDuplicates: 0, balanceAdjusted: false })

    const wrapper = mount(StatementImportDialog, {
      props: { accounts, initialAccountId: 'acc-1' },
      global: {
        plugins: [i18n],
        stubs: {
          UiDialog: { template: '<div><slot /></div>' },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiPicker: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          BalanceImpactSelect: { template: '<div />' },
        },
      },
    })
    await flushPromises()

    const fileInput = wrapper.get('input[type="file"]')
    const csvFile = new File(['Date;Amount;Description\n2026-11-20;-15.40;Grocery Store'], 'statement.csv', { type: 'text/csv' })
    Object.defineProperty(fileInput.element, 'files', { value: [csvFile] })
    await fileInput.trigger('change')
    await flushPromises()

    expect(previewMock).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('Grocery Store')
    expect(wrapper.text()).toContain('Already Imported')

    const commitBtn = wrapper.findAll('button').find((b) => b.classes().includes('monet-button--primary'))
    expect(commitBtn).toBeDefined()
    await commitBtn!.trigger('click')
    await flushPromises()

    expect(commitMock).toHaveBeenCalledWith(
      'acc-1',
      expect.objectContaining({
        affectsBalance: true,
        rows: [
          expect.objectContaining({
            occurredOn: '2026-11-20',
            type: 'EXPENSE',
            amount: '15.40',
            description: 'Grocery Store',
          }),
        ],
      }),
    )
    expect(wrapper.emitted('imported')).toHaveLength(1)
  })
})
