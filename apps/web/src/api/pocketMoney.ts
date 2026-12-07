import { api } from './client'

export interface PocketMoneyAccount {
  id: string
  name: string
  type: 'CASH' | 'SAVINGS'
  currency: string
  balance: string
  recentActivity: {
    id: string
    occurredOn: string
    direction: 'IN' | 'OUT'
    amount: string
    currency: string
    label: string
  }[]
  upcomingAllowances: {
    id: string
    name: string
    frequency: string
    nextRunOn: string
    amount: string
    currency: string
  }[]
  goals: {
    id: string
    name: string
    targetAmount: string
    allocatedAmount: string
    targetDate: string | null
    progressPct: string
    remainingAmount: string
    requiredMonthlySaving: string | null
    status: 'COMPLETED' | 'OVERDUE' | 'ON_TRACK'
  }[]
}

export interface PocketMoneySummary {
  personName: string | null
  accounts: PocketMoneyAccount[]
}

export function getPocketMoneySummary(): Promise<PocketMoneySummary> {
  return api<PocketMoneySummary>('GET', '/pocket-money/summary')
}

export function createChildPocketGoal(payload: {
  accountId: string
  name: string
  targetAmount: string
  targetDate?: string | null
}): Promise<{ id: string }> {
  return api<{ id: string }>('POST', '/pocket-money/goals', payload)
}

export function togglePocketMoneyAccount(
  accountId: string,
  payload: { isPocketMoney: boolean; ownerPersonId?: string | null },
): Promise<{ id: string; isPocketMoney: boolean; ownerPersonId: string | null }> {
  return api('PUT', `/pocket-money/accounts/${accountId}`, payload)
}
