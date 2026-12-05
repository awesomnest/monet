import { createHash } from 'node:crypto';
import { ConflictException, Injectable, Logger, Optional, ServiceUnavailableException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { DelayedError, type JobsOptions, type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { AI_FAILURES, AiProviderError } from '../ai/ai-provider.js';
import { AiCheckRealtimeService } from '../ai/ai-check-realtime.service.js';
import { AiSuggestionsService } from '../ai/ai-suggestions.service.js';
import { backupId } from '../backup/backup-files.js';
import { BackupsService } from '../backup/backups.service.js';
import { AppConfig } from '../config/app-config.js';
import { EcbOfflineError } from '../exchange-rates/ecb.client.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { ReceiptBatchService } from '../receipts/receipt-batch.service.js';
import { ReceiptsService } from '../receipts/receipts.service.js';
import { RecurringService } from '../recurring/recurring.service.js';

const QUEUE_NAMES = ['receipts', 'ai', 'backup', 'exchange-rates'] as const;
type QueueName = (typeof QUEUE_NAMES)[number];
const POLICY: Record<QueueName, { attempts: number; delay: number; timeout: number }> = {
  receipts: { attempts: 5, delay: 2_000, timeout: 120_000 },
  ai: { attempts: 3, delay: 5_000, timeout: 180_000 },
  backup: { attempts: 3, delay: 60_000, timeout: 15 * 60_000 },
  'exchange-rates': { attempts: 5, delay: 60_000, timeout: 60_000 },
};
const REFRESH_ECB = 'refresh-ecb';
const PROCESS_RECURRING_RULES = 'process-recurring-rules';
const TIME_ZONE = 'Europe/Bratislava';
const LOCAL_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});
const SCHEDULES = [
  { queue: 'exchange-rates', id: 'ecb-daily', name: REFRESH_ECB, pattern: '0 30 16 * * *' },
  { queue: 'backup', id: 'daily-backup', name: 'daily-backup', pattern: '0 3 * * *' },
  { queue: 'backup', id: 'cleanup-refresh-tokens', name: 'cleanup-refresh-tokens', pattern: '0 4 * * *' },
  { queue: 'backup', id: 'process-recurring-rules', name: PROCESS_RECURRING_RULES, pattern: '0 6 * * *' },
] as const;
const RECOVER_RECEIPT = 'recover-receipt';
const IMPORT_BATCH_ITEM = 'import-batch-item';
const CLASSIFY_PRODUCT = 'classify-product';
const CLASSIFY_PRODUCTS_BATCH = 'classify-products-batch';
const CREATE_BACKUP = 'create-backup';
const RESTORE_BACKUP = 'restore-backup';
const RECOVERY_INTERVAL_MS = 30_000;
const STALE_AFTER_MS = 15 * 60_000;
const FAILED_JOB_LIMIT = 20;
const FAILED_JOB_AGE_S = 30 * 24 * 60 * 60;
const SAFE_FAILURES = new Set([
  'FS_TIMEOUT', 'FS_UNAVAILABLE', 'FS_NOT_FOUND', 'FS_BLOCKED', 'JSON_PARSE_ERROR',
  ...AI_FAILURES,
]);
const AI_PROVIDER_FAILURES = new Set<string>(AI_FAILURES);
type JobData = {
  receiptId?: string;
  updatedAt?: number;
  batchItemId?: string;
  backupId?: string;
  restoreRequestId?: string;
  inboxItemId?: string;
  inboxItemIds?: string[];
  aiRevision?: string;
};

function jobOptions(name: QueueName): JobsOptions {
  const { attempts, delay } = POLICY[name];
  return {
    attempts,
    backoff: { type: 'exponential', delay },
    removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
    removeOnFail: { age: FAILED_JOB_AGE_S, count: 100 },
  };
}

@Injectable()
export class QueueService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private readonly commandConnection: Redis;
  private readonly workerConnection: Redis;
  private readonly queues = new Map<QueueName, Queue<JobData>>();
  private readonly workers = new Map<QueueName, Worker<JobData>>();
  private retryTimer?: NodeJS.Timeout;
  private recoveryTimer?: NodeJS.Timeout;
  private recoveringBatches = false;
  private recoveringBackups = false;
  private dispatchAiInFlight?: Promise<void>;
  private initialized = false;
  private closing = false;

  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly receipts: ReceiptsService,
    private readonly rates: ExchangeRatesService,
    private readonly batches: ReceiptBatchService,
    private readonly backups: BackupsService,
    private readonly ai: AiSuggestionsService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly realtime?: AiCheckRealtimeService,
    @Optional() private readonly recurring?: RecurringService,
  ) {
    const url = config.get('REDIS_URL');
    const schema = config.get('DATABASE_SCHEMA');
    // Retain the production queue namespace used by the existing ECB worker.
    const prefix = schema ? `monet-${schema}` : 'bull';
    this.commandConnection = new Redis(url, {
      connectTimeout: 5_000, commandTimeout: 2_500, maxRetriesPerRequest: 1, enableOfflineQueue: false,
    });
    this.workerConnection = new Redis(url, { connectTimeout: 5_000, maxRetriesPerRequest: null });
    for (const connection of [this.commandConnection, this.workerConnection]) {
      // Readiness reports outages. Redis errors can include connection details.
      connection.on('error', () => undefined);
    }
    for (const name of QUEUE_NAMES) {
      const queue = new Queue<JobData>(name, {
        prefix, connection: this.commandConnection, defaultJobOptions: jobOptions(name),
      });
      queue.on('error', () => undefined);
      this.queues.set(name, queue);
      const worker = new Worker<JobData>(
        name,
        (job, token, signal) => this.process(name, job, token, signal),
        { prefix, connection: this.workerConnection, concurrency: 1, autorun: false },
      );
      worker.on('error', () => undefined);
      this.workers.set(name, worker);
    }
  }

  onApplicationBootstrap(): void {
    void this.initialize();
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.recoveryTimer);
    await Promise.allSettled([...this.workers.values()].map((worker) => worker.close()));
    await Promise.allSettled([...this.queues.values()].map((queue) => queue.close()));
    this.workerConnection.disconnect();
    this.commandConnection.disconnect();
  }

  async isReady(): Promise<boolean> {
    if (!this.initialized || this.commandConnection.status !== 'ready' || this.workerConnection.status !== 'ready') return false;
    if ([...this.workers.values()].some((worker) => !worker.isRunning())) return false;
    try {
      await Promise.all([...this.queues.values()].map((queue) => queue.getFailedCount()));
      return true;
    } catch {
      return false;
    }
  }

  async failedJobs() {
    if (this.commandConnection.status !== 'ready') throw new Error('Queues are unavailable');
    const cutoff = Date.now() - FAILED_JOB_AGE_S * 1_000;
    const groups = await Promise.all([...this.queues].map(async ([queue, instance]) => {
      const jobs = await instance.getFailed(0, FAILED_JOB_LIMIT - 1);
      return jobs.flatMap((job) => job.id && job.finishedOn && job.finishedOn >= cutoff ? [{
        id: job.id,
        queue,
        finishedAt: new Date(job.finishedOn).toISOString(),
        reason: SAFE_FAILURES.has(job.failedReason) ? job.failedReason : 'JOB_FAILED',
      }] : []);
    }));
    return groups.flat().sort((a, b) => b.finishedAt.localeCompare(a.finishedAt)).slice(0, FAILED_JOB_LIMIT);
  }

  async enqueueBatchItems(itemIds: string[]): Promise<void> {
    if (!itemIds.length) return;
    await this.queues.get('receipts')!.addBulk(itemIds.map((batchItemId) => ({
      name: IMPORT_BATCH_ITEM,
      data: { batchItemId },
      opts: { jobId: `batch-item-${batchItemId}`, removeOnComplete: true },
    })));
  }

  async enqueueBackup(id: string): Promise<void> {
    await this.queues.get('backup')!.add(CREATE_BACKUP, { backupId: id }, { jobId: `create-${id}` });
  }

  async enqueueRestore(id: string, requestId: string): Promise<void> {
    await this.queues.get('backup')!.add(RESTORE_BACKUP, { backupId: id, restoreRequestId: requestId }, {
      jobId: `restore-${requestId}`,
    });
  }

  async dispatchAiSuggestions(waitForInFlight = false, trigger: 'MANUAL' | 'AUTO' = 'AUTO'): Promise<void> {
    if (this.dispatchAiInFlight) {
      if (!waitForInFlight) return;
      await this.dispatchAiInFlight;
    }
    if (this.closing || this.commandConnection.status !== 'ready') return;
    const run = (async () => {
      try {
        const pending = await this.ai.pending();
        if (!pending?.batches.length) return;
        const { batches, revision } = pending;
        this.realtime?.recordQueued(
          trigger,
          batches.flatMap(({ items }) => items),
        );
        const queue = this.queues.get('ai')!;
        const revisionTime = Date.parse(revision);
        const jobs = batches.map(({ ids, fingerprint }) => ({
          name: CLASSIFY_PRODUCTS_BATCH,
          data: { inboxItemIds: ids, aiRevision: revision },
          opts: { jobId: `classify-batch-${fingerprint}-${revisionTime}`, removeOnComplete: true },
        }));
        const ids = new Set(jobs.map(({ opts }) => opts.jobId));
        const failed = await queue.getFailed(0, 99);
        await queue.addBulk(jobs);
        // Retry work whose outcome could not be recorded in PostgreSQL.
        await Promise.all(failed
          .filter((job) => job.id && ids.has(job.id) && !AI_PROVIDER_FAILURES.has(job.failedReason))
          .map((job) => job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true }).catch(() => undefined)));
      } catch {
        // Pending Inbox items can be dispatched on the next pass.
      }
    })();
    this.dispatchAiInFlight = run;
    try {
      await run;
    } finally {
      if (this.dispatchAiInFlight === run) this.dispatchAiInFlight = undefined;
    }
  }

  async triggerAiInboxCheck(includeOpenSuggestions = false): Promise<{ queued: number; runId: string | null }> {
    if (!(await this.ai.isReady())) {
      throw new ConflictException({ error: 'AI_NOT_CONFIGURED', message: 'AI suggestions are not configured' });
    }
    if (this.closing || this.commandConnection.status !== 'ready') {
      throw new ServiceUnavailableException({ error: 'SERVICE_UNAVAILABLE', message: 'Queues unavailable' });
    }
    const queued = await this.ai.resetPendingForManualCheck(includeOpenSuggestions);
    if (queued > 0) {
      await this.dispatchAiSuggestions(true, 'MANUAL');
    } else {
      this.realtime?.recordEmptyManualCheck();
    }
    return { queued, runId: this.realtime?.currentRunId() ?? null };
  }

  private async initialize(): Promise<void> {
    try {
      if (this.commandConnection.status !== 'ready' || this.workerConnection.status !== 'ready') {
        this.retryInitialization();
        return;
      }
      if (!this.initialized) {
        await Promise.all([...this.queues.values()].map((queue) => queue.setGlobalConcurrency(1)));
        for (const { queue, id, name, pattern } of SCHEDULES) {
          await this.queues.get(queue)!.upsertJobScheduler(
            id, { pattern, tz: TIME_ZONE }, { name, opts: jobOptions(queue) },
          );
        }
        await this.enqueueStaleReceipts();
        await Promise.all([this.recoverBatchItems(), this.recoverBackups(), this.dispatchAiSuggestions()]);
        if (!this.closing && this.config.get('NODE_ENV') !== 'test') {
          await this.queues.get('exchange-rates')!.add(REFRESH_ECB, {}, {
            jobId: `ecb-startup-${LOCAL_DATE.format(new Date())}`,
          });
        }
        this.initialized = true;
        if (!this.closing) {
          this.recoveryTimer = setInterval(() => {
            void this.recoverBatchItems();
            void this.recoverBackups();
            void this.dispatchAiSuggestions();
          }, RECOVERY_INTERVAL_MS).unref();
        }
      }
      if (this.closing) return;
      for (const [name, worker] of this.workers) {
        if (!worker.isRunning()) void worker.run().catch(() => {
          if (this.closing) return;
          this.logger.warn(`The ${name} worker stopped. Retrying startup.`);
          this.retryInitialization();
        });
      }
    } catch {
      if (!this.closing && this.commandConnection.status === 'ready') {
        this.logger.warn('Queue setup could not finish. Retrying startup.');
      }
      this.retryInitialization();
    }
  }

  private retryInitialization(): void {
    if (this.closing || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.initialize();
    }, this.initialized ? 5_000 : 1_000).unref();
  }

  private async enqueueStaleReceipts(): Promise<void> {
    const queue = this.queues.get('receipts')!;
    const cutoff = new Date(Date.now() - STALE_AFTER_MS);
    let afterId: string | undefined;
    while (!this.closing) {
      const receipts = await this.prisma.receipt.findMany({
        where: { status: { in: ['NEW', 'PROCESSING'] }, batchItemId: null, updatedAt: { lt: cutoff }, id: { gt: afterId } },
        orderBy: { id: 'asc' },
        select: { id: true, updatedAt: true },
        take: 100,
      });
      if (!receipts.length) return;
      await queue.addBulk(receipts.map(({ id, updatedAt }) => ({
        name: RECOVER_RECEIPT,
        data: { receiptId: id, updatedAt: updatedAt.getTime() },
        opts: { jobId: `recover-${id}-${updatedAt.getTime()}` },
      })));
      afterId = receipts.at(-1)!.id;
    }
  }

  /** Recover durable work left behind by a Redis outage or a stopped worker. */
  private async recoverBatchItems(): Promise<void> {
    if (this.recoveringBatches || this.closing || this.commandConnection.status !== 'ready') return;
    this.recoveringBatches = true;
    try {
      const due = await this.batches.dueItems();
      if (!due.length) return;
      const queue = this.queues.get('receipts')!;
      const failed = await queue.getFailed(0, 99);
      const ids = new Set(due.map(({ id }) => id));
      await this.enqueueBatchItems([...ids]);
      await Promise.all(failed
        .filter((job) => job.name === IMPORT_BATCH_ITEM && job.data.batchItemId && ids.has(job.data.batchItemId))
        .map((job) => job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true }).catch(() => undefined)));
    } catch {
      // The next pass can dispatch anything still pending in PostgreSQL.
    } finally {
      this.recoveringBatches = false;
    }
  }

  private async recoverBackups(): Promise<void> {
    if (this.recoveringBackups || this.closing || this.commandConnection.status !== 'ready') return;
    this.recoveringBackups = true;
    try {
      const pending = await this.backups.pendingJobs();
      const queue = this.queues.get('backup')!;
      const jobs = pending.flatMap((row) => {
        const work: Array<{ name: string; data: JobData; opts: JobsOptions }> = [];
        if (row.status === 'PENDING' || (row.status === 'VERIFIED' && row.cloudStatus === 'PENDING')) {
          work.push({ name: CREATE_BACKUP, data: { backupId: row.id }, opts: { jobId: `create-${row.id}` } });
        }
        if (row.restoreStatus === 'PENDING' && row.restoreRequestId) {
          work.push({
            name: RESTORE_BACKUP, data: { backupId: row.id, restoreRequestId: row.restoreRequestId },
            opts: { jobId: `restore-${row.restoreRequestId}` },
          });
        }
        return work;
      });
      if (!jobs.length) return;
      const ids = new Set(jobs.map((job) => job.opts.jobId));
      const failed = await queue.getFailed(0, 99);
      await queue.addBulk(jobs);
      // A worker can stop before it records the outcome in PostgreSQL.
      await Promise.all(failed.filter((job) => ids.has(job.id))
        .map((job) => job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true }).catch(() => undefined)));
    } catch {
      // The next pass dispatches pending work after PostgreSQL or Redis recovers.
    } finally {
      this.recoveringBackups = false;
    }
  }

  private async process(name: QueueName, job: Job<JobData>, token?: string, workerSignal?: AbortSignal) {
    const deadline = AbortSignal.timeout(POLICY[name].timeout);
    const signal = workerSignal ? AbortSignal.any([workerSignal, deadline]) : deadline;
    try {
      if (name === 'ai' && job.name === CLASSIFY_PRODUCT) {
        const { inboxItemId, aiRevision } = job.data;
        if (!inboxItemId || !aiRevision) throw new UnrecoverableError('JOB_FAILED');
        const retry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
        await this.ai.process(inboxItemId, aiRevision, signal, retry);
        return;
      }
      if (name === 'ai' && job.name === CLASSIFY_PRODUCTS_BATCH) {
        const { inboxItemIds, aiRevision } = job.data;
        if (!inboxItemIds?.length || !aiRevision) throw new UnrecoverableError('JOB_FAILED');
        const retry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
        await this.ai.processBatch(inboxItemIds, aiRevision, signal, retry);
        return;
      }
      if (name === 'receipts' && job.name === IMPORT_BATCH_ITEM) {
        const { batchItemId } = job.data;
        if (!batchItemId) throw new UnrecoverableError('JOB_FAILED');
        const retry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
        const result = await this.batches.process(batchItemId, { signal, retry });
        if (result.pausedUntil) {
          await job.moveToDelayed(result.pausedUntil.getTime(), token);
          throw new DelayedError();
        }
        if (result.failureReason) throw new UnrecoverableError(result.failureReason);
        return;
      }
      if (name === 'receipts' && job.name === RECOVER_RECEIPT) {
        const { receiptId, updatedAt } = job.data;
        if (!receiptId || updatedAt === undefined || !Number.isSafeInteger(updatedAt)) throw new UnrecoverableError('JOB_FAILED');
        const retry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
        const reason = await this.receipts.recoverStuck(receiptId, new Date(updatedAt), { signal, retry });
        if (reason) throw new UnrecoverableError(reason);
        return;
      }
      if (name === 'backup' && job.name === 'cleanup-refresh-tokens') {
        // Keep old hashes while their family still has a live token, so replay can revoke it.
        await this.prisma.$transaction(async (tx) => {
          signal.throwIfAborted();
          await tx.$executeRaw`DELETE FROM refresh_tokens expired
            WHERE expired.expires_at <= now()
              AND NOT EXISTS (
                SELECT 1 FROM refresh_tokens live WHERE live.family_id = expired.family_id
                  AND live.expires_at > now() AND live.revoked_at IS NULL
              )`;
          signal.throwIfAborted();
        });
        await this.notifications?.pruneOld();
        return;
      }
      if (name === 'backup' && job.name === PROCESS_RECURRING_RULES) {
        await this.recurring?.processDueRules(LOCAL_DATE.format(new Date()));
        return;
      }
      if (name === 'exchange-rates' && job.name === REFRESH_ECB) {
        try {
          await this.rates.refresh(signal);
        } catch (error) {
          if (error instanceof EcbOfflineError) return { status: 'skipped', reason: 'OFFLINE' };
          throw error;
        }
        return;
      }
      if (name === 'backup' && job.name === 'daily-backup') {
        if (!(await this.backups.configured())) return { status: 'skipped', reason: 'NOT_CONFIGURED' };
        const token = createHash('sha256').update(job.id ?? String(job.timestamp)).digest('hex').slice(0, 32);
        const id = backupId('DAILY', new Date(job.opts.prevMillis ?? job.timestamp), token);
        await this.backups.register(id);
        await this.enqueueBackup(id);
        return;
      }
      if (name === 'backup' && job.name === CREATE_BACKUP && job.data.backupId) {
        await this.backups.create(job.data.backupId, signal, job.attemptsMade + 1 < (job.opts.attempts ?? 1));
        return;
      }
      if (name === 'backup' && job.name === RESTORE_BACKUP && job.data.backupId && job.data.restoreRequestId) {
        const reason = await this.backups.restore(job.data.backupId, job.data.restoreRequestId, signal);
        if (reason) throw new UnrecoverableError(reason);
        return;
      }
      throw new UnrecoverableError('JOB_FAILED');
    } catch (error) {
      if (name === 'ai') {
        const ids = job.data.inboxItemIds ?? (job.data.inboxItemId ? [job.data.inboxItemId] : []);
        const retry = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
        this.realtime?.markRemainingFailedIfActive(ids, error, retry);
      }
      if (error instanceof UnrecoverableError || error instanceof DelayedError) throw error;
      if (error instanceof AiProviderError && (!error.retryable || error.rateLimited)) {
        throw new UnrecoverableError(error.message);
      }
      if (error instanceof Error && SAFE_FAILURES.has(error.message)) throw error;
      throw new Error('JOB_FAILED');
    }
  }
}
