import { api } from './client'

export type TransactionRuleField = 'COUNTERPARTY' | 'DESCRIPTION' | 'IBAN'
export type TransactionRuleMatchMode = 'CONTAINS' | 'EXACT' | 'REGEX'

export interface TransactionRule {
  id: string
  name: string
  priority: number
  isActive: boolean
  accountId: string | null
  account: { id: string; name: string; currency: string } | null
  transactionType: 'EXPENSE' | 'INCOME' | null
  field: TransactionRuleField
  matchMode: TransactionRuleMatchMode
  pattern: string
  categoryId: string | null
  category: { id: string; nameSk: string; nameEn: string } | null
  incomeSourceId: string | null
  incomeSource: { id: string; label: string; accountId: string } | null
  beneficiaryId: string | null
  beneficiary: { id: string; name: string } | null
  eventId: string | null
  event: { id: string; name: string } | null
  cleanDescription: string | null
  createdAt: string
  updatedAt: string
}

export interface TransactionRulePayload {
  name: string
  priority?: number
  isActive?: boolean
  accountId?: string | null
  transactionType?: 'EXPENSE' | 'INCOME' | null
  field: TransactionRuleField
  matchMode?: TransactionRuleMatchMode
  pattern: string
  categoryId?: string | null
  incomeSourceId?: string | null
  beneficiaryId?: string | null
  eventId?: string | null
  cleanDescription?: string | null
}

export interface TransactionRuleMatch {
  ruleId: string
  ruleName: string
  categoryId: string | null
  incomeSourceId: string | null
  beneficiaryId: string | null
  eventId: string | null
  cleanDescription: string | null
}

export function listTransactionRules(): Promise<{ items: TransactionRule[] }> {
  return api<{ items: TransactionRule[] }>('GET', '/transaction-rules')
}

export function createTransactionRule(payload: TransactionRulePayload): Promise<TransactionRule> {
  return api<TransactionRule>('POST', '/transaction-rules', payload)
}

export function updateTransactionRule(id: string, payload: Partial<TransactionRulePayload>): Promise<TransactionRule> {
  return api<TransactionRule>('PUT', `/transaction-rules/${id}`, payload)
}

export function deleteTransactionRule(id: string): Promise<{ ok: true }> {
  return api<{ ok: true }>('DELETE', `/transaction-rules/${id}`)
}

export function testTransactionRules(payload: {
  accountId?: string | null
  type?: 'EXPENSE' | 'INCOME' | null
  counterparty?: string | null
  description?: string | null
  iban?: string | null
}): Promise<{ match: TransactionRuleMatch | null }> {
  return api<{ match: TransactionRuleMatch | null }>('POST', '/transaction-rules/test', payload)
}
