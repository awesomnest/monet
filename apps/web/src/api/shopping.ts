import { api } from './client'
import type { ProductUnit } from './types'

export type ShoppingListStatus = 'ACTIVE' | 'COMPLETED' | 'ARCHIVED'
export type ShoppingListItemStatus = 'PENDING' | 'CHECKED' | 'PURCHASED'
export type PriceSourceKind = 'RECEIPT' | 'LEAFLET'

export interface ShoppingListItem {
  id: string
  listId: string
  label: string
  productId: string | null
  productName: string | null
  productVariantId: string | null
  variantName: string | null
  customName: string | null
  quantity: string
  unit: ProductUnit | null
  note: string | null
  status: ShoppingListItemStatus
  preferredMerchantId: string | null
  preferredMerchantName: string | null
  purchasedReceiptItemId: string | null
  requestedById: string | null
  requestedByName: string | null
  position: number
  createdAt: string
  updatedAt: string
}

export interface ShoppingSessionSummary {
  id: string
  startedAt: string
  expiresAt: string
}

export interface ActiveShopper {
  userId: string
  name: string
  expiresAt: string
}

export interface ShoppingList {
  id: string
  name: string
  status: ShoppingListStatus
  isTemplate: boolean
  eventId: string | null
  eventName: string | null
  createdById: string
  itemCount: number
  pendingCount: number
  checkedCount: number
  purchasedCount: number
  myActiveSession?: ShoppingSessionSummary | null
  activeShoppers?: ActiveShopper[]
  items: ShoppingListItem[]
  createdAt: string
  updatedAt: string
}

export interface ItemMerchantQuote {
  merchantId: string
  merchantName: string
  unit: ProductUnit | null
  unitPrice: string
  estimatedLineTotal: string
  source: PriceSourceKind
  observedOn: string
  validTo: string | null
  loyaltyProgram: string | null
}

export interface ItemBestPriceSummary {
  itemId: string
  label: string
  productId: string
  quantity: string
  unit: ProductUnit | null
  bestOffer: ItemMerchantQuote | null
  offers: ItemMerchantQuote[]
}

export interface SingleShopPlan {
  merchantId: string
  merchantName: string
  coveredCount: number
  totalPricedCount: number
  coveragePct: string
  estimatedTotalEur: string
  deltaVsCheapestEur: string
  promoCount: number
  missingItemIds: string[]
  lines: {
    itemId: string
    label: string
    estimatedLineTotal: string
    unitPrice: string
    source: PriceSourceKind
    loyaltyProgram: string | null
    validTo: string | null
  }[]
}

export interface SplitShopPlan {
  coveredCount: number
  totalPricedCount: number
  estimatedTotalEur: string
  savingsVsBestSingleEur: string
  shops: {
    merchantId: string
    merchantName: string
    subtotalEur: string
    itemIds: string[]
  }[]
}

export interface ShoppingOptimizationResult {
  listId: string
  asOf: string
  lookbackDays: number
  totalItemCount: number
  pricedItemCount: number
  unpricedItemIds: string[]
  itemBestPrices: ItemBestPriceSummary[]
  singleShopRanking: SingleShopPlan[]
  bestSplitPlan: SplitShopPlan | null
}

export const listShoppingLists = (params?: { status?: ShoppingListStatus; eventId?: string }) => {
  const qs = new URLSearchParams()
  if (params?.status) qs.set('status', params.status)
  if (params?.eventId) qs.set('eventId', params.eventId)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return api<ShoppingList[]>('GET', `/shopping-lists${suffix}`)
}

export const getShoppingList = (id: string) => api<ShoppingList>('GET', `/shopping-lists/${id}`)

export const createShoppingList = (body: { name: string; isTemplate?: boolean; eventId?: string | null }) =>
  api<ShoppingList>('POST', '/shopping-lists', body)

export const updateShoppingList = (
  id: string,
  body: { name?: string; status?: ShoppingListStatus; isTemplate?: boolean; eventId?: string | null },
) => api<ShoppingList>('PUT', `/shopping-lists/${id}`, body)

export const deleteShoppingList = (id: string) => api<void>('DELETE', `/shopping-lists/${id}`)

export const cloneShoppingList = (
  id: string,
  body: { name?: string; eventId?: string | null; isTemplate?: boolean } = {},
) => api<ShoppingList>('POST', `/shopping-lists/${id}/clone`, body)

export const seedShoppingListFromEvent = (id: string) =>
  api<ShoppingList>('POST', `/shopping-lists/${id}/seed-from-event`, {})

export interface ShoppingListSuggestion {
  eventId: string
  eventName: string
  isRecurring: boolean
  lists: { id: string; name: string; status: ShoppingListStatus }[]
  suggestedItem: {
    productId: string | null
    productVariantId: string | null
    customName: string | null
    label: string
    quantity: string
    unit: ProductUnit | null
    purchasedReceiptItemId: string
  }
}

export const addShoppingListItem = (
  listId: string,
  body: {
    productId?: string | null
    productVariantId?: string | null
    customName?: string | null
    quantity?: string
    unit?: ProductUnit | null
    note?: string | null
    status?: ShoppingListItemStatus
    purchasedReceiptItemId?: string | null
  },
) => api<ShoppingListItem>('POST', `/shopping-lists/${listId}/items`, body)

export const updateShoppingListItem = (
  listId: string,
  itemId: string,
  body: { status?: ShoppingListItemStatus; quantity?: string; note?: string | null },
) => api<ShoppingListItem>('PUT', `/shopping-lists/${listId}/items/${itemId}`, body)

export const deleteShoppingListItem = (listId: string, itemId: string) =>
  api<void>('DELETE', `/shopping-lists/${listId}/items/${itemId}`)

export const startShoppingSession = (listId: string, durationMinutes = 90) =>
  api<ShoppingSessionSummary & { listId: string }>('POST', `/shopping-lists/${listId}/shop-session`, {
    durationMinutes,
  })

export const endShoppingSession = (listId: string) =>
  api<void>('DELETE', `/shopping-lists/${listId}/shop-session`)

export const optimizeShoppingListApi = (listId: string, lookbackDays = 180) =>
  api<ShoppingOptimizationResult>('GET', `/shopping-lists/${listId}/optimize?lookbackDays=${lookbackDays}`)
