import { api } from './client'

export type RecurringFrequency = 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY'
export type RecurringBookingMode = 'APPROVE_IN_INBOX' | 'AUTO_BOOK'

export interface RecurringRule {
  id: string
  name: string
  frequency: RecurringFrequency
  interval: number
  dayOfMonth: number | null
  dayOfWeek: number | null
  nextRunOn: string
  endOn: string | null
  reminderDaysBefore: number
  bookingMode: RecurringBookingMode
  isActive: boolean
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER'
  accountId: string
  account: { id: string; name: string; currency: string; type: string }
  toAccountId: string | null
  toAccount: { id: string; name: string; currency: string; type: string } | null
  loanAccountId: string | null
  loanAccount: { id: string; name: string; currency: string; type: string } | null
  amount: string
  principalAmount: string | null
  interestAmount: string | null
  currency: string
  categoryId: string | null
  category: { id: string; nameSk: string; nameEn: string } | null
  beneficiaryId: string | null
  beneficiary: { id: string; name: string } | null
  description: string | null
}

export interface PendingRecurringOccurrence {
  id: string
  ruleId: string
  ruleName: string
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER'
  accountId: string
  dueOn: string
  amount: string
  currency: string
  inboxItemId: string | null
}

export interface RecurringRulePayload {
  name: string
  frequency: RecurringFrequency
  interval?: number
  dayOfMonth?: number | null
  nextRunOn: string
  endOn?: string | null
  reminderDaysBefore?: number
  bookingMode?: RecurringBookingMode
  isActive?: boolean
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER'
  accountId: string
  toAccountId?: string | null
  loanAccountId?: string | null
  amount: string
  categoryId?: string | null
  description?: string | null
}

export function listRecurringRules(): Promise<{ items: RecurringRule[]; pendingOccurrences: PendingRecurringOccurrence[] }> {
  return api<{ items: RecurringRule[]; pendingOccurrences: PendingRecurringOccurrence[] }>('GET', '/recurring-rules')
}

export function createRecurringRule(payload: RecurringRulePayload): Promise<RecurringRule> {
  return api<RecurringRule>('POST', '/recurring-rules', payload)
}

export function updateRecurringRule(id: string, payload: Partial<RecurringRulePayload>): Promise<RecurringRule> {
  return api<RecurringRule>('PUT', `/recurring-rules/${id}`, payload)
}

export function deleteRecurringRule(id: string): Promise<{ ok: true }> {
  return api<{ ok: true }>('DELETE', `/recurring-rules/${id}`)
}

export function runRecurringRuleNow(id: string): Promise<{ id: string; status: string }> {
  return api<{ id: string; status: string }>('POST', `/recurring-rules/${id}/run-now`)
}

export function approveRecurringOccurrence(id: string, payload: { amount?: string; occurredOn?: string } = {}): Promise<{ id: string; status: string }> {
  return api<{ id: string; status: string }>('POST', `/recurring-rules/occurrences/${id}/approve`, payload)
}

export function skipRecurringOccurrence(id: string): Promise<{ id: string; status: string }> {
  return api<{ id: string; status: string }>('POST', `/recurring-rules/occurrences/${id}/skip`)
}
