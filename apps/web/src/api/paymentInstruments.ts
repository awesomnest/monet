import { api } from './client'

export const PAYMENT_INSTRUMENT_KINDS = ['DEBIT_CARD', 'CREDIT_CARD'] as const
export type PaymentInstrumentKind = (typeof PAYMENT_INSTRUMENT_KINDS)[number]

export interface PaymentInstrument {
  id: string
  accountId: string
  label: string
  kind: PaymentInstrumentKind
  holderPersonIds: string[]
  archivedAt: string | null
  updatedAt: string
}

export const paymentInstrumentsPath = (accountId: string) => `/accounts/${accountId}/payment-instruments`

export const listAccountPaymentInstruments = (accountId: string) =>
  api<{ items: PaymentInstrument[]; canManage: boolean }>('GET', paymentInstrumentsPath(accountId))

export const listPaymentInstruments = (options: { minimumAccess?: 'READ' | 'WRITE'; includeArchived?: boolean } = {}) => {
  const query = new URLSearchParams()
  if (options.minimumAccess) query.set('minimumAccess', options.minimumAccess)
  if (options.includeArchived) query.set('includeArchived', 'true')
  const suffix = query.toString()
  return api<PaymentInstrument[]>('GET', `/accounts/payment-instruments${suffix ? `?${suffix}` : ''}`)
}
