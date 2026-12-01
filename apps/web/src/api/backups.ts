export type BackupStatus = 'DISABLED' | 'PENDING' | 'VERIFIED' | 'FAILED'

export interface BackupRecord {
  id: string
  filename: string
  kind: 'DAILY' | 'MANUAL' | 'UPGRADE'
  createdAt: string
  completedAt: string | null
  status: BackupStatus
  error: string | null
  available: boolean
  cloudStatus: BackupStatus
  cloudError: string | null
  restoreStatus: BackupStatus | null
  restoreError: string | null
  restoredAt: string | null
}

export interface BackupOverview {
  enabled: boolean
  cloudConfigured: boolean
  restoreConfigured: boolean
  backups: BackupRecord[]
  lastCloud: BackupRecord | null
  lastCloudUploadAt: string | null
}

export function backupWarnings(data: BackupOverview | null): string[] {
  if (!data) return []
  const latest = data.backups[0]
  const warnings: string[] = []
  if (latest?.error) warnings.push('backups.localWarning')
  if (data.cloudConfigured && data.lastCloud?.cloudError) warnings.push('backups.cloudWarning')
  return warnings
}
