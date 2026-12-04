import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { AppConfig } from '../config/app-config.js';
import type { Backup } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { verifyArchive } from './archive.js';
import { archivePath, backupFilename, backupId, backupIdentity, openArchive, pruneLocalBackups } from './backup-files.js';
import { uploadBackup } from './cloud.js';
import { backupDatabase, restoreDatabase } from './database-tools.js';
import { readSecret, readSecretWithFallback } from './tools.js';

const PASSPHRASE_ERROR = 'BACKUP_PASSPHRASE_UNAVAILABLE';
const RESTORE_CONFIG_ERROR = 'BACKUP_RESTORE_NOT_CONFIGURED';
const SAFE_ERRORS = new Set([
  PASSPHRASE_ERROR, RESTORE_CONFIG_ERROR, 'BACKUP_INVALID_ARCHIVE', 'BACKUP_AUTH_FAILED',
  'BACKUP_CHECKSUM_MISMATCH', 'BACKUP_DUMP_FAILED', 'BACKUP_DATABASE_URL_INVALID',
  'BACKUP_RESTORE_FAILED', 'BACKUP_RESTORE_TARGET_UNSAFE', 'BACKUP_CLOUD_FAILED',
  'BACKUP_CLOUD_CONFIG_INVALID', 'BACKUP_CLOUD_CHECKSUM_MISMATCH',
]);

function safeFailure(error: unknown, signal: AbortSignal, fallback: string): string {
  if (signal.aborted) return 'BACKUP_TIMEOUT';
  return error instanceof Error && SAFE_ERRORS.has(error.message) ? error.message : fallback;
}

function backupView(row: Backup, files: Set<string>) {
  const { restoreRequestId: _, sizeBytes, ...backup } = row;
  return {
    ...backup, sizeBytes: sizeBytes?.toString() ?? null,
    filename: backupFilename(backup.id),
    available: row.status === 'VERIFIED' && files.has(backupFilename(row.id)),
  };
}

@Injectable()
export class BackupsService {
  private readonly logger = new Logger(BackupsService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private get directory() { return this.config.get('BACKUP_DIR'); }
  private get cloudStatus() { return this.config.get('BACKUP_RCLONE_REMOTE') ? 'PENDING' as const : 'DISABLED' as const; }

  private passphrase() {
    return readSecretWithFallback(
      this.config.get('BACKUP_PASSPHRASE_FILE'),
      this.config.get('BACKUP_PASSPHRASE'),
      PASSPHRASE_ERROR,
      16,
    );
  }

  private recoveryUrl() {
    return readSecret(this.config.get('BACKUP_RESTORE_DATABASE_URL_FILE'), RESTORE_CONFIG_ERROR);
  }

  async configured(): Promise<boolean> {
    return this.passphrase().then(() => true, () => false);
  }

  async list() {
    const [rows, lastCloud, lastCloudUpload, enabled, restoreConfigured, files] = await Promise.all([
      this.prisma.backup.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50 }),
      this.prisma.backup.findFirst({
        where: { status: 'VERIFIED', cloudStatus: { not: 'DISABLED' } }, orderBy: { createdAt: 'desc' },
      }),
      this.prisma.backup.findFirst({
        where: { cloudStatus: 'VERIFIED' }, orderBy: { cloudUploadedAt: 'desc' },
      }),
      this.configured(),
      this.recoveryUrl().then(() => true, () => false),
      readdir(this.directory, { withFileTypes: true }).catch(() => []),
    ]);
    const filenames = new Set(files.filter((entry) => entry.isFile()).map((entry) => entry.name));
    return {
      enabled,
      cloudConfigured: Boolean(this.config.get('BACKUP_RCLONE_REMOTE')),
      restoreConfigured,
      backups: rows.map((row) => backupView(row, filenames)),
      lastCloud: lastCloud ? backupView(lastCloud, filenames) : null,
      lastCloudUploadAt: lastCloudUpload?.cloudUploadedAt ?? null,
    };
  }

  async requestBackup(actorId: string): Promise<string> {
    if (!(await this.configured())) throw new ConflictException({
      error: PASSPHRASE_ERROR, message: 'Set up the backup passphrase first.',
    });
    const createdAt = new Date();
    const id = backupId('MANUAL', createdAt);
    await this.prisma.$transaction(async (tx) => {
      await tx.backup.create({ data: { id, kind: 'MANUAL', createdAt, cloudStatus: this.cloudStatus } });
      await this.audit.record({ actorId, action: 'backup.request', entityType: 'backup', entityId: id }, tx);
    });
    return id;
  }

  async register(id: string): Promise<void> {
    const identity = backupIdentity(id);
    if (!identity) throw new Error('BACKUP_INVALID_ARCHIVE');
    await this.prisma.backup.upsert({
      where: { id }, update: {}, create: {
        id, ...identity, cloudStatus: this.cloudStatus,
      },
    });
  }

  async pendingJobs() {
    return this.prisma.backup.findMany({
      where: { OR: [
        { status: 'PENDING' }, { status: 'VERIFIED', cloudStatus: 'PENDING' }, { restoreStatus: 'PENDING' },
      ] },
      select: { id: true, status: true, cloudStatus: true, restoreStatus: true, restoreRequestId: true },
      orderBy: { createdAt: 'asc' }, take: 100,
    });
  }

  async download(id: string) {
    if (!backupIdentity(id)) throw new NotFoundException();
    const row = await this.prisma.backup.findUnique({ where: { id }, select: { status: true } });
    if (row?.status !== 'VERIFIED') throw new NotFoundException();
    try {
      const { file, size } = await openArchive(archivePath(this.directory, id));
      return { stream: file.createReadStream(), size, filename: backupFilename(id) };
    } catch {
      throw new NotFoundException();
    }
  }

  async requestRestore(id: string, actorId: string): Promise<string> {
    if (!backupIdentity(id)) throw new NotFoundException();
    const row = await this.prisma.backup.findUnique({ where: { id }, select: { status: true } });
    if (row?.status !== 'VERIFIED') throw new NotFoundException();
    try {
      const { file } = await openArchive(archivePath(this.directory, id));
      await file.close();
    } catch {
      throw new NotFoundException();
    }
    await this.recoveryUrl().catch(() => {
      throw new ConflictException({ error: RESTORE_CONFIG_ERROR, message: 'Configure a recovery database first.' });
    });
    if (!(await this.configured())) throw new ConflictException({
      error: PASSPHRASE_ERROR, message: 'Set up the backup passphrase first.',
    });
    const requestId = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.backup.updateMany({
        where: { id, OR: [{ restoreStatus: null }, { restoreStatus: { not: 'PENDING' } }] },
        data: { restoreStatus: 'PENDING', restoreRequestId: requestId, restoredAt: null, restoreError: null },
      });
      if (count === 0) throw new ConflictException({ error: 'BACKUP_RESTORE_PENDING', message: 'A restore is already queued.' });
      await this.audit.record({ actorId, action: 'backup.restore.request', entityType: 'backup', entityId: id }, tx);
    });
    return requestId;
  }

  async create(id: string, signal: AbortSignal, retry: boolean): Promise<void> {
    const row = await this.prisma.backup.findUnique({ where: { id } });
    if (!row || row.status === 'FAILED') return;

    if (row.status === 'PENDING') {
      try {
        const result = await backupDatabase({
          directory: this.directory, id, passphrase: await this.passphrase(), signal,
          databaseUrl: this.config.get('DATABASE_URL'), schema: this.config.get('DATABASE_SCHEMA'),
        });
        await this.prisma.backup.update({
          where: { id },
          data: { status: 'VERIFIED', checksum: result.checksum, sizeBytes: BigInt(result.size), completedAt: new Date(), error: null },
        });
      } catch (error) {
        const reason = safeFailure(error, signal, 'BACKUP_STORAGE_FAILED');
        await this.prisma.backup.update({
          where: { id }, data: { status: retry ? 'PENDING' : 'FAILED', error: reason },
        });
        if (!retry) {
          void this.notifications?.notify({
            kind: 'BACKUP_FAILURE',
            url: '/settings/backup',
            dedupeKey: `backup-fail:${id}:local`,
            roles: ['ADMIN'],
            params: { reason },
          });
        }
        throw new Error(reason);
      }
    }

    try {
      if (row.cloudStatus === 'PENDING') await this.upload(id, row.checksum, signal, retry);
    } finally {
      try {
        const pending = await this.prisma.backup.findMany({
          where: { status: 'VERIFIED', OR: [{ cloudStatus: 'PENDING' }, { restoreStatus: 'PENDING' }] },
          select: { id: true },
        });
        await pruneLocalBackups(this.directory, new Set(pending.map((backup) => backupFilename(backup.id))));
      } catch {
        this.logger.warn('Could not clean up expired local backups.');
      }
    }
  }

  private async upload(id: string, previousChecksum: string | null, signal: AbortSignal, retry: boolean): Promise<void> {
    const remote = this.config.get('BACKUP_RCLONE_REMOTE');
    if (!remote) {
      await this.prisma.backup.update({ where: { id }, data: { cloudStatus: 'DISABLED', cloudError: null } });
      return;
    }
    try {
      // Upgrades and upload retries may use an archive saved by a previous process.
      if (previousChecksum) {
        const { checksum } = await verifyArchive(archivePath(this.directory, id), await this.passphrase(), signal);
        if (checksum !== previousChecksum) throw new Error('BACKUP_CHECKSUM_MISMATCH');
      }
      await uploadBackup({
        remote, directory: this.directory, filename: backupFilename(id), signal,
        passwordFile: this.config.get('BACKUP_RCLONE_PASSWORD_FILE'),
      });
      await this.prisma.backup.update({
        where: { id }, data: { cloudStatus: 'VERIFIED', cloudUploadedAt: new Date(), cloudError: null },
      });
    } catch (error) {
      const reason = safeFailure(error, signal, 'BACKUP_CLOUD_FAILED');
      await this.prisma.backup.update({
        where: { id }, data: { cloudStatus: retry ? 'PENDING' : 'FAILED', cloudError: reason },
      });
      if (!retry) {
        void this.notifications?.notify({
          kind: 'BACKUP_FAILURE',
          url: '/settings/backup',
          dedupeKey: `backup-fail:${id}:cloud`,
          roles: ['ADMIN'],
          params: { reason },
        });
      }
      throw new Error(reason);
    }
  }

  async restore(id: string, requestId: string, signal: AbortSignal): Promise<string | undefined> {
    const row = await this.prisma.backup.findUnique({ where: { id } });
    if (row?.restoreStatus !== 'PENDING' || row.restoreRequestId !== requestId) return;
    try {
      await restoreDatabase({
        archive: archivePath(this.directory, id), passphrase: await this.passphrase(), signal,
        databaseUrl: await this.recoveryUrl(), sourceDatabaseUrl: this.config.get('DATABASE_URL'),
      });
    } catch (error) {
      const reason = safeFailure(error, signal, 'BACKUP_RESTORE_FAILED');
      await this.prisma.backup.update({ where: { id }, data: { restoreStatus: 'FAILED', restoreError: reason } });
      return reason;
    }
    await this.prisma.backup.update({
      where: { id }, data: { restoreStatus: 'VERIFIED', restoredAt: new Date(), restoreError: null },
    });
  }
}
