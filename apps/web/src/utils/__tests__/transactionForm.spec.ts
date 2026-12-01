import { describe, expect, it } from 'vitest'
import type { Account } from '@/api/types'
import { buildPayload, needsAccountAmount, needsToAmount, type TransactionForm } from '../transactionForm'

const account = (id: string, currency: Account['currency']): Account => ({
  id,
  name: id,
  type: 'BANK',
  currency,
  openingBalance: '0.00',
  openingDate: '2026-01-01',
  ownerPersonId: null,
  archived: false,
  balance: '0.00',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const eur = account('eur', 'EUR')
const eur2 = account('eur2', 'EUR')
const usd = account('usd', 'USD')
const czk = account('czk', 'CZK')
const accounts = [eur, eur2, usd, czk]

const form = (patch: Partial<TransactionForm> = {}): TransactionForm => ({
  type: 'EXPENSE',
  accountId: 'eur',
  toAccountId: null,
  amount: '12,50',
  currency: null,
  occurredOn: '2026-02-01',
  accountAmount: '',
  conversionMode: 'BANK',
  exchangeRate: '',
  amountEur: '',
  toAmount: '',
  categoryId: null,
  beneficiaryId: null,
  description: '',
  ...patch,
})

describe('buildPayload', () => {
  it('builds a simple EUR expense with money as a point-decimal string', () => {
    const r = buildPayload(form({ description: ' Milk ', categoryId: 'c1', beneficiaryId: 'p1' }), accounts)
    expect(r).toEqual({
      ok: true,
      payload: { accountId: 'eur', amount: '12.50', currency: 'EUR', occurredOn: '2026-02-01', categoryId: 'c1', beneficiaryId: 'p1', description: 'Milk' },
    })
  })

  it('needs an account and a valid amount and date', () => {
    expect(buildPayload(form({ accountId: null }), accounts)).toEqual({ ok: false, error: 'pickAccount' })
    expect(buildPayload(form({ amount: '0' }), accounts)).toEqual({ ok: false, error: 'amount' })
    expect(buildPayload(form({ amount: '1,234' }), accounts)).toEqual({ ok: false, error: 'amount' })
    expect(buildPayload(form({ occurredOn: '' }), accounts)).toEqual({ ok: false, error: 'date' })
  })

  it('requires the bank-charged amount for a foreign currency on an EUR account', () => {
    const base = form({ currency: 'USD' })
    expect(needsAccountAmount(base, eur)).toBe(true)
    expect(buildPayload(base, accounts)).toEqual({ ok: false, error: 'accountAmount' })
    const ok = buildPayload({ ...base, accountAmount: '9,20', exchangeRate: '1,087' }, accounts)
    expect(ok).toMatchObject({ ok: true, payload: { currency: 'USD', amount: '12.50', accountAmount: '9.20', exchangeRate: '1.087' } })
  })

  it('does not send accountAmount when the currency matches the account', () => {
    const r = buildPayload(form({ accountAmount: '99' }), accounts)
    expect(r.ok && 'accountAmount' in r.payload).toBe(false)
  })

  it('needs a rate when neither side is EUR', () => {
    const base = form({ accountId: 'usd', currency: 'CZK', accountAmount: '3' })
    expect(buildPayload(base, accounts)).toEqual({ ok: false, error: 'exchangeRate' })
    expect(buildPayload({ ...base, exchangeRate: '24,5' }, accounts).ok).toBe(true)
  })

  it('rejects a malformed rate', () => {
    expect(buildPayload(form({ currency: 'USD', accountAmount: '9', exchangeRate: 'abc' }), accounts)).toEqual({ ok: false, error: 'exchangeRate' })
  })

  it('sends ECB mode with the actual account amount and leaves reporting to the server', () => {
    const r = buildPayload(form({ currency: 'USD', conversionMode: 'ECB', accountAmount: '9,20', exchangeRate: '1.5', amountEur: '8' }), accounts)
    expect(r).toEqual({
      ok: true,
      payload: { accountId: 'eur', amount: '12.50', currency: 'USD', occurredOn: '2026-02-01', accountAmount: '9.20', conversionMode: 'ECB' },
    })
  })

  it('takes the EUR amount directly in manual mode without requiring a bank rate', () => {
    const base = form({ accountId: 'usd', conversionMode: 'MANUAL' })
    expect(buildPayload(base, accounts)).toEqual({ ok: false, error: 'amountEur' })
    expect(buildPayload({ ...base, amountEur: '10,20' }, accounts)).toMatchObject({
      ok: true,
      payload: { currency: 'USD', conversionMode: 'MANUAL', amountEur: '10.20' },
    })
  })
})

describe('buildPayload for transfers', () => {
  it('moves money between same-currency accounts without toAmount, category or beneficiary', () => {
    const r = buildPayload(form({ type: 'TRANSFER', toAccountId: 'eur2', categoryId: 'c1', beneficiaryId: 'p1' }), accounts)
    expect(r).toEqual({ ok: true, payload: { accountId: 'eur', toAccountId: 'eur2', amount: '12.50', currency: 'EUR', occurredOn: '2026-02-01' } })
  })

  it('refuses the same account and a missing target', () => {
    expect(buildPayload(form({ type: 'TRANSFER', toAccountId: 'eur' }), accounts)).toEqual({ ok: false, error: 'sameAccount' })
    expect(buildPayload(form({ type: 'TRANSFER' }), accounts)).toEqual({ ok: false, error: 'pickAccount' })
  })

  it('requires the received amount for a cross-currency transfer', () => {
    const base = form({ type: 'TRANSFER', toAccountId: 'usd' })
    expect(needsToAmount(base, eur, usd)).toBe(true)
    expect(buildPayload(base, accounts)).toEqual({ ok: false, error: 'toAmount' })
    const ok = buildPayload({ ...base, toAmount: '13,5' }, accounts)
    expect(ok).toMatchObject({ ok: true, payload: { amount: '12.50', toAmount: '13.5', toAccountId: 'usd' } })
  })

  it('needs a rate when a transfer has no EUR side', () => {
    const base = form({ type: 'TRANSFER', accountId: 'usd', toAccountId: 'czk', toAmount: '300' })
    expect(buildPayload(base, accounts)).toEqual({ ok: false, error: 'exchangeRate' })
    expect(buildPayload({ ...base, exchangeRate: '1,087' }, accounts).ok).toBe(true)
  })

  it('does not need a rate when the target is EUR', () => {
    const base = form({ type: 'TRANSFER', accountId: 'usd', toAccountId: 'eur', toAmount: '11' })
    expect(buildPayload(base, accounts).ok).toBe(true)
  })
})
