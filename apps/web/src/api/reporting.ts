import type { AccountType, Category, Currency, LoanTerms } from './types'

export const BREAKDOWNS = ['category', 'merchant', 'person', 'event', 'monthly', 'balanceImpact'] as const
export type Breakdown = (typeof BREAKDOWNS)[number]

export interface ExpenseRow {
  id: string | null
  nameEn: string | null
  nameSk: string | null
  expenseEur: string
  incomeEur?: string
}

interface MonthRow {
  month: string
  incomeEur: string
  expenseEur: string
}

export interface ReportData {
  period: { from: string; to: string }
  totals: { incomeEur: string; expenseEur: string }
  breakdowns: Record<Exclude<Breakdown, 'monthly'>, ExpenseRow[]> & { monthly: MonthRow[] }
  summary?: ReportData['totals'] & {
    balanceEur: string | null
    assetsEur?: string | null
    liabilitiesEur?: string | null
    missingBalanceCurrencies: Currency[]
    inboxOpen: number
    importedReceipts: number
  }
}

interface NamedOption {
  id: string
  name: string
}

export interface ReportOptions {
  accounts: (NamedOption & { currency: Currency })[]
  persons: NamedOption[]
  categories: Category[]
  merchants: NamedOption[]
  events: NamedOption[]
  tags: NamedOption[]
}

export type ComparisonGrouping = 'incomeSource' | 'receiptCategory'

export interface ComparedAmounts {
  previousEur: string
  currentEur: string
  changeEur: string
}

export interface ComparedRow extends ComparedAmounts {
  id: string | null
  nameEn: string | null
  nameSk: string | null
  archived: boolean
}

export interface MonthComparison {
  grouping: ComparisonGrouping
  groupId: string | null
  previous: ReportData['period'] & { month: string }
  current: ReportData['period'] & { month: string }
  totals: ComparedAmounts
  rows: ComparedRow[]
}

export interface NetWorthAccountSnapshot {
  id: string
  name: string
  type: AccountType
  currency: Currency
  archived: boolean
  balance: string
  balanceEur: string | null
  investedAmount: string | null
  unrealizedGain: string | null
  loan: LoanTerms | null
}

export interface NetWorthPoint {
  date: string
  netWorthEur: string | null
  assetsEur: string | null
  liabilitiesEur: string | null
  liquidEur: string | null
  investmentsEur: string | null
  creditCardsEur: string | null
  loansEur: string | null
  unrealizedGainEur: string | null
  missingCurrencies: Currency[]
}

export interface NetWorthSeriesPoint extends NetWorthPoint {
  month: string
}

export interface NetWorthReport {
  period: { from: string; to: string }
  current: NetWorthPoint & { accounts: NetWorthAccountSnapshot[] }
  series: NetWorthSeriesPoint[]
}

export type InflationPreset = 'yoy' | 'halfYear' | 'quarter' | 'custom'

export interface InflationProductRow {
  productId: string
  productName: string
  brandName: string | null
  categoryId: string | null
  categoryNameEn: string | null
  categoryNameSk: string | null
  unit: 'KG' | 'L' | 'PIECE'
  baseUnitPrice: string
  compareUnitPrice: string
  changePct: string
  weightPct: string
  weightedContributionPct: string
  baseSpendEur: string
  compareSpendEur: string
}

export interface InflationCategoryRow {
  categoryId: string | null
  nameEn: string | null
  nameSk: string | null
  inflationPct: string
  baseSpendEur: string
  compareSpendEur: string
  matchedProductCount: number
}

export interface InflationSeriesPoint {
  month: string
  indexValue: string
  inflationPct: string
  observedProductCount: number
}

export interface InflationReport {
  preset: InflationPreset
  base: { from: string; to: string }
  compare: { from: string; to: string }
  summary: {
    inflationPct: string | null
    indexValue: string | null
    matchedProductCount: number
    coveragePct: string
    baseBasketSpendEur: string
    compareBasketSpendEur: string
    totalMappedCompareSpendEur: string
  }
  series: InflationSeriesPoint[]
  categories: InflationCategoryRow[]
  topDrivers: InflationProductRow[]
  topDrops: InflationProductRow[]
}

export interface RecurringExpenseItem {
  key: string
  label: string
  source: 'DETECTED' | 'LOAN'
  categoryId: string | null
  categoryNameEn: string | null
  categoryNameSk: string | null
  expectedAmountEur: string
  occurrences: number
  expectedDay: number | null
  paidThisMonth: boolean
}

export interface BudgetPaceItem {
  categoryId: string
  nameEn: string
  nameSk: string
  limitEur: string
  actualMtdEur: string
  projectedMonthEndEur: string
  projectedUtilizationPct: string
  status: 'ON_TRACK' | 'AT_RISK' | 'OVER_BUDGET'
}

export interface ForecastMonthPoint {
  month: string
  expectedIncomeEur: string
  expectedExpenseEur: string
  lowExpenseEur: string
  highExpenseEur: string
  expectedNetEur: string
}

export interface PredictionsReport {
  asOf: string
  currentMonth: {
    month: string
    daysInMonth: number
    elapsedDays: number
    remainingDays: number
    actualMtdIncomeEur: string
    actualMtdExpenseEur: string
    upcomingRecurringEur: string
    projectedVariableRemainingEur: string
    projectedIncomeEur: string
    projectedExpenseEur: string
    projectedNetEur: string
  }
  recurring: RecurringExpenseItem[]
  budgetWatch: BudgetPaceItem[]
  forecast: ForecastMonthPoint[]
  methodology: {
    trailingMonthsUsed: number
    detectedRecurringCount: number
    loanObligationsCount: number
    limitedHistory: boolean
  }
}

export interface AnalyticsSavingsMonth {
  month: string
  incomeEur: string
  expenseEur: string
  netEur: string
  savingsRatePct: string | null
}

export interface AnalyticsShopBasketRow {
  merchantId: string
  merchantName: string
  basketTotalEur: string
  deltaVsCheapestEur: string
  deltaPctVsCheapest: string
  latestObservationDate: string
}

export interface AnalyticsShopBasketItem {
  productId: string
  productName: string
  brandName: string | null
  unit: 'KG' | 'L' | 'PIECE'
  prices: { merchantId: string; unitPrice: string; occurredOn: string }[]
}

export interface AnalyticsYoyCategoryRow {
  categoryId: string | null
  nameEn: string | null
  nameSk: string | null
  priorEur: string
  currentEur: string
  changeEur: string
  changePct: string | null
}

export interface AnalyticsVolumePriceRow {
  productId: string
  productName: string
  brandName: string | null
  unit: 'KG' | 'L' | 'PIECE'
  priorSpendEur: string
  currentSpendEur: string
  spendDeltaEur: string
  priceEffectEur: string
  volumeEffectEur: string
}

export interface AnalyticsReport {
  asOf: string
  financialHealth: {
    months: number
    totalIncomeEur: string
    totalExpenseEur: string
    totalSavedEur: string
    averageSavingsRatePct: string | null
    liquidAssetsEur: string | null
    avgMonthlyExpenseEur: string
    emergencyRunwayMonths: string | null
    missingCurrencies: Currency[]
    series: AnalyticsSavingsMonth[]
  }
  shopBasket: {
    basketDays: number
    sharedItemCount: number
    cheapestMerchantId: string | null
    maxSavingsEur: string
    shops: AnalyticsShopBasketRow[]
    items: AnalyticsShopBasketItem[]
  }
  yoy: {
    prior: { from: string; to: string }
    current: { from: string; to: string }
    categories: AnalyticsYoyCategoryRow[]
    volumeVsPrice: {
      totalSpendDeltaEur: string
      totalPriceEffectEur: string
      totalVolumeEffectEur: string
      products: AnalyticsVolumePriceRow[]
    }
  }
}
