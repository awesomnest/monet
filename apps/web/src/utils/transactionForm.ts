import type { Account, ConversionMode, Currency, TransactionType, TransferDestination } from '@/api/types'
import { toApiAmount, toApiRate } from './money'

/** What the user typed. Everything is a string, exactly as in the inputs. */
export interface TransactionForm {
  type: TransactionType
  accountId: string | null
  toAccountId: string | null
  amount: string
  currency: Currency | null
  occurredOn: string
  accountAmount: string
  conversionMode: ConversionMode
  exchangeRate: string
  amountEur: string
  toAmount: string
  categoryId: string | null
  beneficiaryId: string | null
  description: string
}

export type PayloadResult =
  | { ok: true; payload: Record<string, string> }
  | { ok: false; error: 'pickAccount' | 'sameAccount' | 'amount' | 'accountAmount' | 'exchangeRate' | 'amountEur' | 'toAmount' | 'date' }

/** The currency of a booking: transfers use the source account's currency, others may differ from it. */
export function effectiveCurrency(form: TransactionForm, account: Account | undefined): Currency | null {
  if (form.type === 'TRANSFER') return account?.currency ?? null
  return form.currency ?? account?.currency ?? null
}

/** True when the booking currency differs from the account currency, so the bank-charged amount is needed. */
export function needsAccountAmount(form: TransactionForm, account: Account | undefined): boolean {
  const currency = effectiveCurrency(form, account)
  return form.type !== 'TRANSFER' && Boolean(account && currency && currency !== account.currency)
}

/** True when a transfer moves money between accounts of different currencies. */
export function needsToAmount(form: TransactionForm, from: Account | undefined, to: Pick<TransferDestination, 'id' | 'currency'> | undefined): boolean {
  return form.type === 'TRANSFER' && Boolean(from && to?.currency && from.currency !== to.currency)
}

/** Validates the form and builds the API body. Money stays a string, with a decimal point. */
export function buildPayload(form: TransactionForm, accounts: Account[], destinations: Pick<TransferDestination, 'id' | 'currency'>[] = accounts): PayloadResult {
  const from = accounts.find((a) => a.id === form.accountId)
  if (!from) return { ok: false, error: 'pickAccount' }
  const to = form.type === 'TRANSFER' ? destinations.find((a) => a.id === form.toAccountId) : undefined
  if (form.type === 'TRANSFER') {
    if (!to) return { ok: false, error: 'pickAccount' }
    if (to.id === from.id) return { ok: false, error: 'sameAccount' }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.occurredOn)) return { ok: false, error: 'date' }

  const amount = toApiAmount(form.amount)
  if (!amount) return { ok: false, error: 'amount' }

  const currency = effectiveCurrency(form, from)
  if (!currency) return { ok: false, error: 'pickAccount' }

  const payload: Record<string, string> = {
    accountId: from.id,
    amount,
    currency,
    occurredOn: form.occurredOn,
  }

  if (needsAccountAmount(form, from)) {
    const charged = toApiAmount(form.accountAmount)
    if (!charged) return { ok: false, error: 'accountAmount' }
    payload.accountAmount = charged
  }

  if (currency !== 'EUR') {
    payload.conversionMode = form.conversionMode
    if (form.conversionMode === 'MANUAL') {
      const amountEur = toApiAmount(form.amountEur)
      if (!amountEur) return { ok: false, error: 'amountEur' }
      payload.amountEur = amountEur
    } else if (form.conversionMode === 'BANK') {
      const requiresRate = (to ? to.currency : from.currency) !== null && (to ? to.currency : from.currency) !== 'EUR'
      if (requiresRate || (form.exchangeRate ?? '').trim()) {
        const rate = toApiRate(form.exchangeRate)
        if (!rate) return { ok: false, error: 'exchangeRate' }
        payload.exchangeRate = rate
      }
    }
  }

  if (to) {
    payload.toAccountId = to.id
    if (needsToAmount(form, from, to) || (form.toAmount ?? '').trim()) {
      const received = toApiAmount(form.toAmount)
      if (!received) return { ok: false, error: 'toAmount' }
      payload.toAmount = received
    }
  } else {
    if (form.categoryId) payload.categoryId = form.categoryId
    if (form.beneficiaryId) payload.beneficiaryId = form.beneficiaryId
  }

  const description = (form.description ?? '').trim()
  if (description) payload.description = description
  return { ok: true, payload }
}

/** Idempotency-Key for one submit of one dialog. Works on plain HTTP, where randomUUID is unavailable. */
export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
