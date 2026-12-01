import { api } from './client'
import type { ProductUnit } from './types'

export type OfferSource = 'MANUAL' | 'AI_LEAFLET' | 'FEED_SYNC'

export interface PromotionalOffer {
  id: string
  merchantId: string
  merchantName: string
  productId: string | null
  productName: string | null
  productVariantId: string | null
  variantName: string | null
  rawTitle: string
  promoPrice: string
  regularPrice: string | null
  quantity: string
  unit: ProductUnit | null
  sizeAmount: string | null
  sizeUnit: ProductUnit | null
  normalizedUnit: ProductUnit | null
  normalizedUnitPrice: string | null
  loyaltyProgram: string | null
  validFrom: string
  validTo: string
  source: OfferSource
  externalKey: string | null
  matchingListNames: string[]
  hitsMinPriceAlert: boolean
  createdAt: string
  updatedAt: string
}

export interface ListOffersResponse {
  asOf: string
  feedConfigured: boolean
  items: PromotionalOffer[]
}

export interface LeafletPreviewOffer {
  rawTitle: string
  promoPrice: string
  regularPrice?: string | null
  quantity?: string
  unit?: ProductUnit | null
  sizeAmount?: string | null
  sizeUnit?: ProductUnit | null
  loyaltyProgram?: string | null
  matchedProductId: string | null
  matchedProductName: string | null
}

export interface LeafletExtractPreviewResponse {
  merchantId: string | null
  merchantName: string | null
  validFrom: string
  validTo: string
  offers: LeafletPreviewOffer[]
}

export interface MerchantOption {
  id: string
  name: string
}

export interface CreateOfferPayload {
  merchantId?: string | null
  merchantName?: string
  productId?: string | null
  rawTitle: string
  promoPrice: string
  regularPrice?: string | null
  quantity?: string
  unit?: ProductUnit | null
  sizeAmount?: string | null
  sizeUnit?: ProductUnit | null
  loyaltyProgram?: string | null
  validFrom: string
  validTo: string
  source?: OfferSource
}

export const listLeafletMerchants = () => api<MerchantOption[]>('GET', '/leaflets/merchants')

export const listLeafletOffers = (params?: {
  activeOnly?: boolean
  matchingLists?: boolean
  merchantId?: string | null
}) => {
  const qs = new URLSearchParams()
  if (params?.activeOnly === false) qs.set('activeOnly', 'false')
  if (params?.matchingLists) qs.set('matchingLists', 'true')
  if (params?.merchantId) qs.set('merchantId', params.merchantId)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return api<ListOffersResponse>('GET', `/leaflets/offers${suffix}`)
}

export const createLeafletOffer = (body: CreateOfferPayload) =>
  api<PromotionalOffer>('POST', '/leaflets/offers', body)

export const batchCreateLeafletOffers = (offers: CreateOfferPayload[]) =>
  api<{ id: string; createdCount: number; items: PromotionalOffer[] }>('POST', '/leaflets/offers/batch', { offers })

export const deleteLeafletOffer = (id: string) => api<void>('DELETE', `/leaflets/offers/${id}`)

export const extractLeafletPreview = (file: File) => {
  const form = new FormData()
  form.append('file', file)
  return api<LeafletExtractPreviewResponse>('POST', '/leaflets/extract-preview', form)
}

export const syncLeafletFeed = () =>
  api<{ adapter: string; total: number; created: number; updated: number }>('POST', '/leaflets/sync', {})
