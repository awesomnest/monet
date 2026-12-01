import { api } from '@/api/client'

export const BUDGET_CADENCES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const
export type BudgetCadence = (typeof BUDGET_CADENCES)[number]

export type BudgetStatus = 'ON_TRACK' | 'NEAR_LIMIT' | 'OVER_BUDGET'
export type BudgetUpdateScope = 'IN_PLACE' | 'FORWARD' | 'THIS_PERIOD'
export type BudgetDeleteScope = 'ALL' | 'FORWARD'

export interface BudgetCategoryInfo {
  nameEn: string
  nameSk: string
  parentId: string | null
  deletedAt: string | null
}

export interface BudgetPace {
  elapsedDays: number
  totalDays: number
  elapsedPct: string
}

export interface BudgetItem {
  id: string
  cadence: BudgetCadence
  period: string
  month: string | null
  startsOn: string
  endsOn: string | null
  isRecurring: boolean
  isOverride: boolean
  recurringLimitEur: string | null
  categoryId: string | null
  category: BudgetCategoryInfo | null
  includesChildren: boolean
  coveredByParentBudget: boolean
  parentBudgetCategoryName: { nameEn: string; nameSk: string } | null
  limitEur: string
  spentEur: string
  remainingEur: string
  utilizationPct: string
  status: BudgetStatus
  updatedAt: string
}

export interface UnbudgetedCategory {
  categoryId: string
  category: {
    nameEn: string
    nameSk: string
    parentId: string | null
  }
  spentEur: string
}

export interface BudgetPeriodSummary {
  budgetedEur: string
  spentEur: string
  remainingEur: string
  onTrackCount: number
  nearLimitCount: number
  overBudgetCount: number
  totalCount: number
}

export interface BudgetPeriodResponse {
  cadence: BudgetCadence
  period: string
  month: string | null
  from: string
  to: string
  pace: BudgetPace
  overall: BudgetItem | null
  householdSpentEur: string
  summary: BudgetPeriodSummary
  items: BudgetItem[]
  unbudgeted: UnbudgetedCategory[]
}

export interface BudgetsOverviewResponse {
  asOf: string
  cadences: Record<BudgetCadence, BudgetPeriodResponse>
}

export interface BudgetAveragesResponse {
  monthsUsed: number
  from: string
  to: string
  overallMonthlyAvgEur: string
  byCategoryMonthlyAvgEur: Record<string, string>
}

export interface CreateBudgetPayload {
  cadence: BudgetCadence
  period: string
  categoryId: string | null
  limitEur: string
  isRecurring: boolean
  endsPeriod?: string | null
}

export interface UpdateBudgetPayload {
  limitEur: string
  updatedAt: string
  scope?: BudgetUpdateScope
  period?: string
  endsPeriod?: string | null
}

export function fetchBudgets(cadence: BudgetCadence, period?: string): Promise<BudgetPeriodResponse> {
  const params = new URLSearchParams({ cadence })
  if (period) params.set('period', period)
  return api<BudgetPeriodResponse>('GET', `/budgets?${params}`)
}

export function fetchBudgetsOverview(): Promise<BudgetsOverviewResponse> {
  return api<BudgetsOverviewResponse>('GET', '/budgets/overview')
}

export function fetchBudgetAverages(): Promise<BudgetAveragesResponse> {
  return api<BudgetAveragesResponse>('GET', '/budgets/averages')
}

export function createBudget(payload: CreateBudgetPayload): Promise<unknown> {
  return api('POST', '/budgets', payload)
}

export function updateBudget(id: string, payload: UpdateBudgetPayload): Promise<unknown> {
  return api('PUT', `/budgets/${id}`, payload)
}

export function deleteBudget(
  id: string,
  updatedAt: string,
  options?: { scope?: BudgetDeleteScope; period?: string },
): Promise<void> {
  const params = new URLSearchParams({ updatedAt })
  if (options?.scope) params.set('scope', options.scope)
  if (options?.period) params.set('period', options.period)
  return api<void>('DELETE', `/budgets/${id}?${params}`)
}
