import { api } from './client'

export const INCOME_SOURCE_KINDS = ['SALARY', 'RENTAL', 'INTEREST', 'DIVIDEND', 'FREELANCE', 'OTHER'] as const
export type IncomeSourceKind = (typeof INCOME_SOURCE_KINDS)[number]

export interface IncomeSource {
  id: string
  accountId: string
  label: string
  kind: IncomeSourceKind
  archivedAt: string | null
  updatedAt: string
}

export const incomeSourcesPath = (accountId: string) => `/accounts/${accountId}/income-sources`
export const listIncomeSources = (accountId: string) =>
  api<{ items: IncomeSource[]; canManage: boolean }>('GET', incomeSourcesPath(accountId))
