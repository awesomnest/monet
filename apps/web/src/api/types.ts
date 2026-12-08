export type Role = 'ADMIN' | 'ADULT' | 'CHILD'
export type Currency = 'EUR' | 'USD' | 'CZK' | 'PLN' | 'HUF'
export type AccountType = 'BANK' | 'CASH' | 'SAVINGS' | 'CREDIT_CARD' | 'INVESTMENT' | 'LOAN'
export type TransactionType = 'INCOME' | 'EXPENSE' | 'TRANSFER'
export type TransactionSource = 'RECEIPT' | 'MANUAL'
export type ConversionMode = 'BANK' | 'MANUAL' | 'ECB'

export const CURRENCIES: Currency[] = ['EUR', 'USD', 'CZK', 'PLN', 'HUF']
export const ACCOUNT_TYPES: AccountType[] = ['BANK', 'CASH', 'SAVINGS', 'CREDIT_CARD', 'INVESTMENT', 'LOAN']

export const isReceiptAccount = (account: Pick<Account, 'currency' | 'archived' | 'type'>): boolean =>
  account.currency === 'EUR' && !account.archived && account.type !== 'INVESTMENT' && account.type !== 'LOAN'

export type AccountAccess = 'NONE' | 'SEE' | 'READ' | 'WRITE'
export const ACCOUNT_ACCESS: AccountAccess[] = ['NONE', 'SEE', 'READ', 'WRITE']

export interface LoanTerms {
  lenderName: string | null
  originalPrincipal: string | null
  interestRatePct: string | null
  maturityDate: string | null
  monthlyPayment: string | null
}

export interface AccountLabel {
  id: string
  name: string
  type: AccountType
  access: 'SEE'
}

export interface TransferDestination {
  id: string
  name: string | null
  currency: Currency | null
}

export interface Account {
  id: string
  name: string
  type: AccountType
  currency: Currency
  defaultAffectsBalance?: boolean
  openingBalance: string
  openingDate: string
  ownerPersonId: string | null
  ownerPersonIds?: string[]
  othersAccess?: AccountAccess
  access?: 'READ' | 'WRITE'
  canManage?: boolean
  transferLabel?: string | null
  archived: boolean
  balance: string
  investedAmount?: string | null
  unrealizedGain?: string | null
  loan?: LoanTerms | null
  updatedAt: string
}

export interface Category {
  id: string
  nameSk: string
  nameEn: string
  parentId: string | null
  deleted: boolean
  updatedAt: string
}

export interface TagLabel {
  id: string
  name: string
}

export interface Tag extends TagLabel {
  updatedAt: string
}

export interface EventOption {
  id: string
  name: string
}

export type EventRecurrence = 'NONE' | 'MONTHLY' | 'YEARLY'
export type EventDateRule = 'FIXED_DATE' | 'EASTER'

export interface EventSummary extends EventOption {
  description: string | null
  budget: string | null
  startDate: string | null
  endDate: string | null
  recurrence: EventRecurrence
  dateRule: EventDateRule
  recurrenceMonth: number | null
  recurrenceDay: number | null
  easterOffsetDays: number | null
  leadDays: number
  seriesId: string | null
  occurrenceYear: number | null
  occurrenceMonth: number | null
  spentAmount: string
  tags: TagLabel[]
  updatedAt: string
}

export interface EventDetail extends EventSummary {
  receiptItems: {
    id: string
    rawName: string
    receiptId: string
    occurredOn: string | null
    totalPrice: string
  }[]
  transactions: {
    id: string
    type: TransactionType
    description: string | null
    occurredOn: string
    amountEur: string
  }[]
}

export interface UpcomingEventSeries {
  seriesId: string
  sourceEventId: string
  sourceEventName: string
  existingEventId: string | null
  existingEventName: string | null
  recurrence: EventRecurrence
  dateRule: EventDateRule
  leadDays: number
  targetDate: string
  planningStartsOn: string
  daysUntil: number
  isInLeadWindow: boolean
  occurrenceYear: number
  occurrenceMonth: number | null
  suggestedName: string
  historicalProductCount: number
}

export interface UpcomingEventsResponse {
  asOf: string
  items: UpcomingEventSeries[]
}

export interface EventHistoricalItem {
  productId: string
  productName: string
  productVariantId: string | null
  categoryId: string | null
  categoryNameEn: string | null
  categoryNameSk: string | null
  unit: string | null
  purchaseCount: number
  lastPurchasedOn: string | null
  lastQuantity: string
  lastTotalPrice: string
  lastNormalizedUnitPrice: string | null
  lastMerchantId: string | null
  lastMerchantName: string | null
  occurrenceNames: string[]
}

export interface EventHistoricalItemsResponse {
  eventId: string
  seriesId: string | null
  occurrenceCount: number
  items: EventHistoricalItem[]
}

export const PRODUCT_UNITS = ['KG', 'L', 'PIECE'] as const
export type ProductUnit = (typeof PRODUCT_UNITS)[number]

export const MAPPING_SOURCES = ['MANUAL', 'RULE', 'AI'] as const
export type MappingSource = (typeof MAPPING_SOURCES)[number]

export interface Brand {
  id: string
  name: string
  updatedAt: string
}

export interface Product {
  id: string
  name: string
  brandId: string | null
  brand: Brand | null
  categoryId: string | null
  defaultUnit: ProductUnit | null
  isActive: boolean
  updatedAt: string
}

export interface CatalogueProduct extends Product {
  category: (Pick<Category, 'nameSk' | 'nameEn'> & { deletedAt: string | null }) | null
}

export interface ProductDetail extends CatalogueProduct {
  variants: ProductVariant[]
}

export interface ProductPrice {
  id: string
  receiptId: string
  occurredOn: string
  merchant: { id: string; name: string } | null
  variant: string | null
  shelfUnitPrice: string
  normalizedUnitPrice: string | null
  normalizedUnit: ProductUnit | null
}

export interface ProductPriceHistory extends Page<ProductPrice> {
  product: Pick<Product, 'id' | 'name' | 'brand'>
  comparison: ProductPrice[]
  totalPages: number
}

export interface ProductVariant {
  id: string
  name: string
  sizeAmount: string
  sizeUnit: ProductUnit
  barcode: string | null
  updatedAt: string
}

export interface ItemMapping {
  id: string
  merchant: { id: string; name: string; ico: string | null } | null
  normalizedName: string
  product: Product
  productVariant: ProductVariant | null
  source: MappingSource
  updatedAt: string
}

export interface Person {
  id: string
  name: string
  isActive: boolean
  userId: string | null
}

export interface ManagedUser {
  id: string
  email: string
  role: Role
  locale: string
  isActive: boolean
  mustChangePassword: boolean
  person: { id: string; name: string } | null
}

export interface Transaction {
  affectsBalance?: boolean
  redacted?: boolean
  direction?: 'IN' | 'OUT'
  accountName?: string
  canEdit?: boolean
  canDelete?: boolean
  id: string
  type: TransactionType
  accountId: string
  incomeSourceId?: string | null
  paymentInstrumentId?: string | null
  paymentInstrumentLabel?: string | null
  payerPersonId?: string | null
  payerName?: string | null
  toAccountId: string | null
  amount: string
  currency: Currency
  exchangeRate: string | null
  exchangeRateDate: string | null
  estimatedRate: boolean
  conversionMode: ConversionMode | null
  amountEur: string
  accountAmount: string
  toAmount: string | null
  occurredOn: string
  description: string | null
  categoryId: string | null
  receiptId: string | null
  receiptStatus?: ReceiptStatus | null
  eventId: string | null
  eventName: string | null
  tags: TagLabel[]
  beneficiaryId: string | null
  deleted: boolean
  updatedAt: string
}

export interface ExchangeRateQuote {
  rate: string
  rateDate: string
  estimated: boolean
  amountEur: string | null
}

export interface Page<T> {
  page: number
  pageSize: number
  total: number
  items: T[]
}

export interface AuditLogEntry {
  id: string
  createdAt: string
  actorId: string | null
  entityType: string
  entityId: string | null
  action: string
  before: unknown
  after: unknown
}

export interface SystemSettings {
  baseCurrency: Currency
  version: string
}

export const AI_PROVIDERS = ['OFF', 'OPENAI', 'AZURE_OPENAI', 'GEMINI', 'GROQ', 'LOCAL'] as const
export type AiProvider = (typeof AI_PROVIDERS)[number]

export const AI_REASONING_MODES = ['BALANCED', 'FAST'] as const
export type AiReasoningMode = (typeof AI_REASONING_MODES)[number]

export const AI_CATALOGUE_LANGUAGES = ['SK', 'EN', 'AUTO'] as const
export type AiCatalogueLanguage = (typeof AI_CATALOGUE_LANGUAGES)[number]

export interface AiSettings {
  aiProvider: AiProvider
  aiModel?: string
  aiEndpoint?: string
  aiBatchSize?: number
  aiRetryIntervalMinutes?: number
  aiReasoningMode?: AiReasoningMode
  aiCatalogueLanguage?: AiCatalogueLanguage
  aiApiKeySource?: 'saved' | 'environment' | 'unreadable'
  aiReady?: boolean
  updatedAt: string | null
}

export interface AiModelTestResult {
  model: string
  ok: boolean
  error?: 'AI_TIMEOUT' | 'AI_PROVIDER_REJECTED' | 'AI_PROVIDER_UNAVAILABLE'
}

export interface AiConnectionTestResult {
  ok: boolean
  models: AiModelTestResult[]
}

export interface AiInboxCheckResult {
  queued: number
  runId?: string | null
}

export type AiCheckRunStatus =
  | 'IDLE'
  | 'QUEUED'
  | 'RUNNING'
  | 'RETRYING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_ERRORS'
  | 'FAILED'

export type AiCheckItemState =
  | 'QUEUED'
  | 'PROCESSING'
  | 'SUGGESTED'
  | 'UNMATCHED'
  | 'RETRYING'
  | 'REJECTED'
  | 'FAILED'

export interface AiCheckCounts {
  total: number
  queued: number
  processing: number
  suggested: number
  unmatched: number
  retrying: number
  rejected: number
  failed: number
}

export interface AiCheckItemUpdate {
  inboxItemId: string
  receiptId: string
  rawName: string
  merchantName: string | null
  state: AiCheckItemState
  source?: 'LOCAL' | 'AI'
  productName?: string
  confidence?: number
  error?: string
  rateLimited?: boolean
  updatedAt: string
}

export interface AiCheckSnapshot {
  runId: string | null
  status: AiCheckRunStatus
  trigger: 'MANUAL' | 'AUTO' | null
  startedAt: string | null
  updatedAt: string | null
  finishedAt: string | null
  counts: AiCheckCounts
  lastError: { code: string; rateLimited?: boolean } | null
  recentItems: AiCheckItemUpdate[]
}

export interface PriceWarningSettings {
  thresholdPercent: number
  historySize: number
  updatedAt: string | null
}

export interface FailedJob {
  id: string
  queue: 'receipts' | 'ai' | 'backup' | 'exchange-rates'
  finishedAt: string
  reason: 'FS_TIMEOUT' | 'FS_UNAVAILABLE' | 'FS_NOT_FOUND' | 'FS_BLOCKED' | 'JSON_PARSE_ERROR'
    | 'AI_TIMEOUT' | 'AI_PROVIDER_REJECTED' | 'AI_PROVIDER_UNAVAILABLE' | 'JOB_FAILED'
}

export interface PersonName {
  id: string
  name: string
}

export type ReceiptStatus = 'NEW' | 'PROCESSING' | 'PROCESSED' | 'NEEDS_REVIEW' | 'FAILED' | 'DUPLICATE'
export const RECEIPT_STATUSES: ReceiptStatus[] = ['PROCESSED', 'NEEDS_REVIEW', 'FAILED', 'DUPLICATE', 'PROCESSING', 'NEW']
export const UNBOOKED_RECEIPT_STATUSES: ReceiptStatus[] = ['NEEDS_REVIEW', 'FAILED', 'DUPLICATE', 'PROCESSING', 'NEW']

export type ReceiptBatchStatus = 'AWAITING_UPLOAD' | 'UPLOAD_INCOMPLETE' | 'PROCESSING' | 'PAUSED' | 'COMPLETED'

export interface ReceiptBatchHistoryItem {
  status?: ReceiptBatchStatus
  jobId: string
  createdAt: string
  total: number
}

export interface ReceiptBatchResult {
  id: string
  position: number
  date?: string | null
  fileName: string
  status: 'QUEUED' | 'IMPORTED' | 'FAILED' | 'DUPLICATE'
  failureReason: string | null
  receiptId: string | null
  originalReceiptId: string | null
  inboxItem: { id: string; status: 'OPEN' | 'RESOLVED' | 'DISMISSED' } | null
}

export interface ReceiptBatch extends ReceiptBatchHistoryItem {
  status: ReceiptBatchStatus
  safeToClose: boolean
  fullyReviewed: number
  affectsBalance: boolean | null
  openingDates: { before: number; since: number; unavailable: number; unassigned: number }
  draft: {
    submissionKey: string
    accountId: string | null
    beneficiaryId: string | null
    savedPositions: number[]
  } | null
  decisions: ReceiptDecisionGroup[]
  counts: { pending: number; imported: number; failed: number; duplicates: number; notFound: number }
  pause: { reason: 'DAILY_LIMIT' | 'FS_BLOCKED'; resumeAt: string } | null
  items: ReceiptBatchResult[]
}

export interface ReceiptDecisionGroup {
  itemId: string
  name: string
  shop: string | null
  count: number
  amount: string
  coverage: number
  suggestion?: { id: string; confidence: number; name: string }
}

export type DiscountAllocationSource = 'AUTO_INLINE' | 'AUTO_PROPORTIONAL' | 'MANUAL'

export interface ReceiptDiscountAllocation {
  id: string
  targetItemId: string
  amount: string
  source: DiscountAllocationSource
}

export interface ReceiptReceivedDiscount {
  id: string
  discountItemId: string
  amount: string
  source: DiscountAllocationSource
}

export interface ReceiptItem {
  id: string
  position: number
  rawName: string
  itemType?: string
  classificationOpen?: boolean
  kind: 'ITEM' | 'DISCOUNT'
  quantity: string
  totalPrice: string
  reviewedTotalPrice: string | null
  netTotalPrice?: string
  allocatedDiscountTotal?: string | null
  allocatedOutTotal?: string | null
  unallocatedDiscountTotal?: string | null
  isTrailingLumpSum?: boolean
  discountAllocations?: ReceiptDiscountAllocation[]
  receivedDiscounts?: ReceiptReceivedDiscount[]
  unitPrice: string | null
  vatRate: string | null
  normalizedUnit: string | null
  normalizedUnitPrice: string | null
  productId: string | null
  productName: string | null
  productVariantId: string | null
  variantName: string | null
  mappingSource: string | null
  beneficiaryId: string | null
  eventId: string | null
  eventName: string | null
  tags: TagLabel[]
  updatedAt: string
}

/** The store address from the receipt. Only the detail response has it. */
export interface ReceiptLocation {
  street: string | null
  number: string | null
  municipality: string | null
  postalCode: string | null
}

export interface Receipt {
  affectsBalance?: boolean | null
  id: string
  status: ReceiptStatus
  failureReason: string | null
  duplicateOfReceiptId: string | null
  accountId: string | null
  paymentInstrumentId?: string | null
  paymentInstrumentLabel?: string | null
  payerPersonId?: string | null
  payerName?: string | null
  beneficiaryId: string | null
  merchantId: string | null
  merchantName: string | null
  locationId: string | null
  location?: ReceiptLocation | null
  transactionId: string | null
  issuedAt: string | null
  occurredOn: string | null
  totalAmount: string | null
  currency: string | null
  receiptType: string | null
  reviewReasons: string[]
  createdAt: string
  updatedAt: string
  items?: ReceiptItem[]
}

/** What a CHILD gets back from an upload: enough to know how it went, nothing about the receipt. */
export interface UploadReply {
  id: string
  status: ReceiptStatus
  failureReason: string | null
}

export interface LookupStatus {
  paused: boolean
  usedToday: number
  dailyCap: number
}

export interface ProductOption {
  id: string
  name: string
  brand: { name: string } | null
}

export interface ProductVariantOption {
  id: string
  name: string
}

export const INBOX_TYPES = [
  'UNKNOWN_PRODUCT', 'UNKNOWN_CATEGORY', 'FAILED_IMPORT', 'AI_SUGGESTION', 'POSSIBLE_DUPLICATE',
  'PRICE_WARNING', 'RECEIPT_TOTAL_MISMATCH', 'ACCOUNT_REQUIRED', 'UNREADABLE_QR',
] as const
export type InboxType = (typeof INBOX_TYPES)[number]

export interface InboxItem {
  id: string
  type: InboxType
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED'
  entityType: string
  entityId: string
  payload: Record<string, unknown> | null
  createdAt: string
  context: {
    name: string | null
    receiptId: string | null
    originalReceiptId: string | null
    merchantId?: string | null
    merchantName: string | null
    occurredOn: string | null
    totalAmount: string | null
    lineQuantity?: string | null
    lineUnit?: string | null
    lineTotalPrice?: string | null
    normalizedGroupKey?: string | null
    suggestedProductName: string | null
    suggestedVariantName: string | null
    suggestedCategoryNameSk: string | null
    suggestedCategoryNameEn: string | null
    suggestedConfidence: number | null
  }
}

export interface CapturePreset {
  id: string
  label: string
  accountId: string | null
  paymentInstrumentId: string | null
  payerPersonId: string | null
  beneficiaryId: string | null
  affectsBalance: boolean
}

export interface ItemMappingRecord {
  id: string
  merchantId: string | null
  normalizedName: string
  productId: string
  productVariantId: string | null
  source: 'MANUAL' | 'AI' | 'RULE'
  updatedAt: string
  merchant: { id: string; name: string } | null
  product: {
    id: string
    name: string
    brand: { id: string; name: string } | null
    category?: { id: string; nameSk: string; nameEn: string } | null
  }
  productVariant: { id: string; name: string; sizeAmount: string; sizeUnit: string } | null
}

export interface InboxPage extends Page<InboxItem> {
  counts: Partial<Record<InboxType, number>>
  totalPages: number
  aiReady?: boolean
}

export interface InboxDecision {
  productId?: string
  productVariantId?: string
  newProduct?: { name: string; categoryId?: string; defaultUnit?: ProductUnit }
  newVariant?: { name: string; sizeAmount: string; sizeUnit: ProductUnit }
  categoryId?: string
  accountId?: string
  paymentInstrumentId?: string | null
  payerPersonId?: string | null
  qrPayload?: string
  beneficiaryId?: string | null
  duplicateDecision?: 'CONFIRM' | 'KEEP_BOTH'
  corrections?: { itemId: string; totalPrice: string }[]
}

export type InboxBulkResult = { id: string; success: true } | { id: string; success: false; error: string }

export interface TransactionTemplate {
  id: string
  name: string
  type: 'EXPENSE' | 'INCOME'
  accountId: string
  incomeSourceId?: string | null
  paymentInstrumentId?: string | null
  payerPersonId?: string | null
  categoryId: string | null
  beneficiaryId: string | null
  description: string | null
}
