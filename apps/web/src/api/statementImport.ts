import { api } from './client'

export const STATEMENT_PRESETS = ['AUTO', 'SLSP_GEORGE', 'REVOLUT', 'GENERIC'] as const
export type StatementPreset = (typeof STATEMENT_PRESETS)[number]
export type ResolvedStatementPreset = Exclude<StatementPreset, 'AUTO'>

export interface StatementColumnMapping {
  delimiter?: ',' | ';' | '\t'
  dateColumn: number
  amountColumn?: number
  debitColumn?: number
  creditColumn?: number
  feeColumn?: number
  currencyColumn?: number
  descriptionColumn?: number
  counterpartyColumn?: number
  balanceColumn?: number
  stateColumn?: number
}

export interface StatementMatch {
  transactionId: string
  receiptId: string | null
  occurredOn: string
  amount: string
  description: string | null
  merchantName: string | null
  confidence: 'HIGH' | 'MEDIUM'
}

export interface StatementPreviewRow {
  rowNumber: number
  occurredOn: string
  type: 'EXPENSE' | 'INCOME'
  amount: string
  currency: string
  currencyMismatch: boolean
  description: string
  balanceAfter: string | null
  status: 'NEW' | 'MATCHED' | 'SKIPPED'
  skipReason: string | null
  match: StatementMatch | null
}

export interface StatementPreview {
  account: {
    id: string
    name: string
    currency: string
    openingDate: string
    defaultAffectsBalance: boolean
  }
  detectedPreset: ResolvedStatementPreset
  delimiter: ',' | ';' | '\t'
  headers: string[]
  mapping: StatementColumnMapping
  summary: {
    totalRows: number
    newCount: number
    matchedCount: number
    skippedCount: number
    currencyMismatchCount: number
  }
  closingBalance: {
    date: string
    bankBalance: string
    ledgerBalance: string
    difference: string
  } | null
  rows: StatementPreviewRow[]
}

export interface CommitStatementRow {
  occurredOn: string
  type: 'EXPENSE' | 'INCOME'
  amount: string
  description?: string | null
  categoryId?: string | null
  paymentInstrumentId?: string | null
  payerPersonId?: string | null
}

export interface StatementCommitResult {
  id: string
  importedCount: number
  transactionIds: string[]
  adjustmentId: string | null
  affectsBalance: boolean
  balance: string
}

export function previewStatementCsv(
  accountId: string,
  file: File,
  options: { preset?: StatementPreset; mapping?: Partial<StatementColumnMapping> } = {},
): Promise<StatementPreview> {
  const form = new FormData()
  form.append('file', file)
  if (options.preset) form.append('preset', options.preset)
  if (options.mapping) form.append('mapping', JSON.stringify(options.mapping))
  return api<StatementPreview>('POST', `/accounts/${accountId}/statement-imports/preview`, form)
}

export function commitStatementImport(
  accountId: string,
  payload: {
    affectsBalance: boolean
    rows: CommitStatementRow[]
    reconcileBalance?: { date: string; bankBalance: string } | null
  },
): Promise<StatementCommitResult> {
  return api<StatementCommitResult>('POST', `/accounts/${accountId}/statement-imports/commit`, payload)
}
