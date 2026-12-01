import type { ProductUnit } from './types'

export const PRICE_ALERT_RULE_KINDS = ['MAX_PRICE', 'MIN_PRICE', 'PERCENT_CHANGE', 'MUTE'] as const
export type PriceAlertRuleKind = (typeof PRICE_ALERT_RULE_KINDS)[number]

export const PRICE_ALERT_DIRECTIONS = ['UP', 'DOWN', 'BOTH'] as const
export type PriceAlertDirection = (typeof PRICE_ALERT_DIRECTIONS)[number]

export interface PriceAlertRule {
  id: string
  kind: PriceAlertRuleKind
  productId: string | null
  categoryId: string | null
  unit: ProductUnit | null
  targetUnitPrice: string | null
  thresholdPercent: number | null
  direction: PriceAlertDirection | null
  isActive: boolean
  product: { id: string; name: string; brandName: string | null; defaultUnit: ProductUnit | null } | null
  category: { id: string; nameEn: string; nameSk: string } | null
  createdAt: string
  updatedAt: string
}

export interface PriceAlertTrigger {
  id: string
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED'
  createdAt: string
  resolvedAt: string | null
  receiptItemId: string
  receiptId: string | null
  occurredOn: string | null
  merchantName: string | null
  productId: string | null
  productName: string | null
  brandName: string | null
  unit: ProductUnit | null
  unitPrice: string | null
  medianUnitPrice: string | null
  targetUnitPrice: string | null
  ruleId: string | null
  ruleKind: PriceAlertRuleKind | null
  direction: PriceAlertDirection | null
  thresholdPercent: number | null
}

export interface PriceAlertTriggersPage {
  items: PriceAlertTrigger[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}
