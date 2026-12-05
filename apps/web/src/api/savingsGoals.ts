import { api } from './client'

export interface SavingsGoal {
  id: string
  accountId: string
  account: { id: string; name: string; currency: string; type: string }
  name: string
  targetAmount: string
  allocatedAmount: string
  targetDate: string | null
  isEmergencyFund: boolean
  sortOrder: number
  progressPct: string
  remainingAmount: string
  requiredMonthlySaving: string | null
  status: 'COMPLETED' | 'OVERDUE' | 'ON_TRACK'
}

export interface SavingsGoalAccountSummary {
  accountId: string
  balance: string
  totalAllocated: string
  unallocatedBalance: string
  overAllocated: boolean
  currency: string
}

export function listSavingsGoals(): Promise<{ items: SavingsGoal[]; accountSummaries: SavingsGoalAccountSummary[] }> {
  return api<{ items: SavingsGoal[]; accountSummaries: SavingsGoalAccountSummary[] }>('GET', '/savings-goals')
}

export function createSavingsGoal(payload: {
  accountId: string
  name: string
  targetAmount: string
  allocatedAmount?: string
  targetDate?: string | null
  isEmergencyFund?: boolean
}): Promise<SavingsGoal> {
  return api<SavingsGoal>('POST', '/savings-goals', payload)
}

export function updateSavingsGoal(
  id: string,
  payload: { name?: string; targetAmount?: string; targetDate?: string | null; isEmergencyFund?: boolean },
): Promise<SavingsGoal> {
  return api<SavingsGoal>('PUT', `/savings-goals/${id}`, payload)
}

export function allocateSavingsGoal(id: string, payload: { delta?: string; allocatedAmount?: string }): Promise<SavingsGoal> {
  return api<SavingsGoal>('POST', `/savings-goals/${id}/allocate`, payload)
}

export function archiveSavingsGoal(id: string): Promise<{ ok: true }> {
  return api<{ ok: true }>('DELETE', `/savings-goals/${id}`)
}
