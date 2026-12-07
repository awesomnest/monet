import { api } from './client'

export interface GlobalSearchResult {
  transactions: {
    id: string
    type: string
    occurredOn: string
    amount: string
    currency: string
    description: string | null
    merchantName: string | null
    accountName: string
  }[]
  receipts: {
    id: string
    uid: string
    occurredOn: string | null
    totalAmount: string | null
    currency: string
    merchantName: string | null
  }[]
  receiptItems: {
    id: string
    receiptId: string
    rawName: string
    productId: string | null
    productName: string | null
    totalPrice: string
    currency: string
    occurredOn: string | null
    merchantName: string | null
    warrantyUntil: string | null
  }[]
  merchants: { id: string; name: string; ico: string | null }[]
  events: { id: string; name: string; startDate: string | null; endDate: string | null }[]
  tags: { id: string; name: string }[]
}

export interface WarrantyItem {
  id: string
  receiptId: string
  receiptUid: string
  occurredOn: string | null
  merchantName: string | null
  rawName: string
  productId: string | null
  productName: string | null
  totalPrice: string
  currency: string
  warrantyMonths: number | null
  warrantyUntil: string
  warrantyNote: string | null
  daysRemaining: number
  status: 'ACTIVE' | 'EXPIRING_SOON' | 'EXPIRED'
}

export function globalSearch(q: string, limit = 5): Promise<GlobalSearchResult> {
  return api<GlobalSearchResult>('GET', `/search?q=${encodeURIComponent(q)}&limit=${limit}`)
}

export function listWarranties(status: 'all' | 'active' | 'expiring' | 'expired' = 'all'): Promise<{ items: WarrantyItem[] }> {
  return api<{ items: WarrantyItem[] }>('GET', `/warranties?status=${status}`)
}

export function updateReceiptItemWarranty(
  itemId: string,
  payload: { warrantyMonths?: number | null; warrantyUntil?: string | null; warrantyNote?: string | null },
): Promise<{ id: string; receiptId: string; warrantyMonths: number | null; warrantyUntil: string | null; warrantyNote: string | null }> {
  return api('PUT', `/receipt-items/${itemId}/warranty`, payload)
}
