import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AccountAccessService } from '../accounts/account-access.service.js';
import { AiProviderError } from './ai-provider.js';

export type AiCheckRunStatus =
  | 'IDLE'
  | 'QUEUED'
  | 'RUNNING'
  | 'RETRYING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_ERRORS'
  | 'FAILED';

export type AiCheckItemState =
  | 'QUEUED'
  | 'PROCESSING'
  | 'SUGGESTED'
  | 'UNMATCHED'
  | 'RETRYING'
  | 'REJECTED'
  | 'FAILED';

export interface AiCheckItemSeed {
  id: string;
  receiptId: string;
  accountId: string | null;
  rawName: string;
  merchantName: string | null;
}

export interface AiCheckTrackedItem {
  inboxItemId: string;
  receiptId: string;
  accountId: string | null;
  rawName: string;
  merchantName: string | null;
  state: AiCheckItemState;
  source?: 'LOCAL' | 'AI';
  productName?: string;
  confidence?: number;
  error?: string;
  rateLimited?: boolean;
  updatedAt: string;
}

export interface AiCheckPublicItem {
  inboxItemId: string;
  receiptId: string;
  rawName: string;
  merchantName: string | null;
  state: AiCheckItemState;
  source?: 'LOCAL' | 'AI';
  productName?: string;
  confidence?: number;
  error?: string;
  rateLimited?: boolean;
  updatedAt: string;
}

export interface AiCheckCounts {
  total: number;
  queued: number;
  processing: number;
  suggested: number;
  unmatched: number;
  retrying: number;
  rejected: number;
  failed: number;
}

export interface AiCheckSnapshot {
  runId: string | null;
  status: AiCheckRunStatus;
  trigger: 'MANUAL' | 'AUTO' | null;
  startedAt: string | null;
  updatedAt: string | null;
  finishedAt: string | null;
  counts: AiCheckCounts;
  lastError: { code: string; rateLimited?: boolean } | null;
  recentItems: AiCheckPublicItem[];
}

const RECENT_ITEM_LIMIT = 50;

function emptyCounts(): AiCheckCounts {
  return {
    total: 0,
    queued: 0,
    processing: 0,
    suggested: 0,
    unmatched: 0,
    retrying: 0,
    rejected: 0,
    failed: 0,
  };
}

function deriveRunStatus(counts: AiCheckCounts, previousStatus: AiCheckRunStatus): AiCheckRunStatus {
  if (counts.total === 0) {
    return previousStatus === 'IDLE' ? 'IDLE' : 'COMPLETED';
  }
  if (counts.processing > 0) return 'RUNNING';
  if (counts.queued > 0) return previousStatus === 'RUNNING' ? 'RUNNING' : 'QUEUED';
  if (counts.retrying > 0) return 'RETRYING';
  const failedTotal = counts.rejected + counts.failed;
  if (failedTotal > 0 && counts.suggested === 0 && counts.unmatched === 0) return 'FAILED';
  if (failedTotal > 0) return 'COMPLETED_WITH_ERRORS';
  return 'COMPLETED';
}

function classifyError(error: unknown, retry: boolean): {
  state: 'REJECTED' | 'RETRYING' | 'FAILED';
  code: string;
  rateLimited: boolean;
} {
  if (error instanceof AiProviderError) {
    if (error.message === 'AI_PROVIDER_REJECTED') {
      return { state: 'REJECTED', code: error.message, rateLimited: false };
    }
    if (error.rateLimited || (error.retryable && retry)) {
      return { state: 'RETRYING', code: error.message, rateLimited: error.rateLimited };
    }
    return { state: 'FAILED', code: error.message, rateLimited: error.rateLimited };
  }
  return {
    state: retry ? 'RETRYING' : 'FAILED',
    code: 'JOB_FAILED',
    rateLimited: false,
  };
}

@Injectable()
export class AiCheckRealtimeService {
  private runId: string | null = null;
  private status: AiCheckRunStatus = 'IDLE';
  private trigger: 'MANUAL' | 'AUTO' | null = null;
  private startedAt: string | null = null;
  private updatedAt: string | null = null;
  private finishedAt: string | null = null;
  private lastError: { code: string; rateLimited?: boolean } | null = null;
  private readonly items = new Map<string, AiCheckTrackedItem>();
  private recentOrder: string[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly access: AccountAccessService) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  currentRunId(): string | null {
    return this.runId;
  }

  recordEmptyManualCheck(): string {
    const now = new Date().toISOString();
    this.runId = randomUUID();
    this.trigger = 'MANUAL';
    this.status = 'COMPLETED';
    this.startedAt = now;
    this.updatedAt = now;
    this.finishedAt = now;
    this.lastError = null;
    this.items.clear();
    this.recentOrder = [];
    this.notify();
    return this.runId;
  }

  recordQueued(trigger: 'MANUAL' | 'AUTO', seeds: AiCheckItemSeed[]): string | null {
    if (!seeds.length) {
      return trigger === 'MANUAL' ? this.recordEmptyManualCheck() : this.runId;
    }
    const now = new Date().toISOString();
    const activeRun = this.status === 'QUEUED' || this.status === 'RUNNING';
    if (!activeRun || !this.runId) {
      this.runId = randomUUID();
      this.startedAt = now;
      this.items.clear();
      this.recentOrder = [];
    }
    if (trigger === 'MANUAL' || !this.trigger) this.trigger = trigger;
    this.finishedAt = null;
    this.lastError = null;

    for (const seed of seeds) {
      const existing = this.items.get(seed.id);
      if (existing && existing.state === 'PROCESSING') continue;
      this.items.set(seed.id, {
        inboxItemId: seed.id,
        receiptId: seed.receiptId,
        accountId: seed.accountId,
        rawName: seed.rawName,
        merchantName: seed.merchantName,
        state: 'QUEUED',
        updatedAt: now,
      });
    }
    this.refreshRunState(now);
    this.notify();
    return this.runId;
  }

  markProcessing(seeds: AiCheckItemSeed[]): void {
    if (!seeds.length) return;
    const now = new Date().toISOString();
    if (!this.runId || this.status === 'IDLE' || this.status === 'COMPLETED' || this.status === 'COMPLETED_WITH_ERRORS' || this.status === 'FAILED') {
      this.runId = randomUUID();
      this.trigger ??= 'AUTO';
      this.startedAt = now;
      this.items.clear();
      this.recentOrder = [];
      this.lastError = null;
    }
    this.finishedAt = null;

    for (const seed of seeds) {
      this.items.set(seed.id, {
        inboxItemId: seed.id,
        receiptId: seed.receiptId,
        accountId: seed.accountId,
        rawName: seed.rawName,
        merchantName: seed.merchantName,
        state: 'PROCESSING',
        updatedAt: now,
      });
      this.touchRecent(seed.id);
    }
    this.refreshRunState(now);
    this.notify();
  }

  markSuggested(
    seed: AiCheckItemSeed,
    source: 'LOCAL' | 'AI',
    details?: { productName?: string; confidence?: number },
  ): void {
    const now = new Date().toISOString();
    this.ensureRunStarted(now);
    this.items.set(seed.id, {
      inboxItemId: seed.id,
      receiptId: seed.receiptId,
      accountId: seed.accountId,
      rawName: seed.rawName,
      merchantName: seed.merchantName,
      state: 'SUGGESTED',
      source,
      ...(details?.productName ? { productName: details.productName } : {}),
      ...(details?.confidence !== undefined ? { confidence: details.confidence } : {}),
      updatedAt: now,
    });
    this.touchRecent(seed.id);
    this.refreshRunState(now);
    this.notify();
  }

  markUnmatched(seed: AiCheckItemSeed, source: 'LOCAL' | 'AI' = 'AI'): void {
    const now = new Date().toISOString();
    this.ensureRunStarted(now);
    this.items.set(seed.id, {
      inboxItemId: seed.id,
      receiptId: seed.receiptId,
      accountId: seed.accountId,
      rawName: seed.rawName,
      merchantName: seed.merchantName,
      state: 'UNMATCHED',
      source,
      updatedAt: now,
    });
    this.touchRecent(seed.id);
    this.refreshRunState(now);
    this.notify();
  }

  markBatchFailed(seeds: AiCheckItemSeed[], error: unknown, retry: boolean): void {
    if (!seeds.length) return;
    const now = new Date().toISOString();
    this.ensureRunStarted(now);
    const classified = classifyError(error, retry);
    this.lastError = {
      code: classified.code,
      ...(classified.rateLimited ? { rateLimited: true } : {}),
    };
    for (const seed of seeds) {
      this.items.set(seed.id, {
        inboxItemId: seed.id,
        receiptId: seed.receiptId,
        accountId: seed.accountId,
        rawName: seed.rawName,
        merchantName: seed.merchantName,
        state: classified.state,
        error: classified.code,
        ...(classified.rateLimited ? { rateLimited: true } : {}),
        updatedAt: now,
      });
      this.touchRecent(seed.id);
    }
    this.refreshRunState(now);
    this.notify();
  }

  markRemainingFailedIfActive(ids: string[], error: unknown, retry: boolean): void {
    const pending = ids
      .map((id) => this.items.get(id))
      .filter((item): item is AiCheckTrackedItem => Boolean(item && (item.state === 'QUEUED' || item.state === 'PROCESSING')));
    if (!pending.length) return;
    this.markBatchFailed(
      pending.map((item) => ({
        id: item.inboxItemId,
        receiptId: item.receiptId,
        accountId: item.accountId,
        rawName: item.rawName,
        merchantName: item.merchantName,
      })),
      error,
      retry,
    );
  }

  markSkipped(ids: string[]): void {
    if (!ids.length) return;
    let changed = false;
    for (const id of ids) {
      const existing = this.items.get(id);
      if (existing && (existing.state === 'QUEUED' || existing.state === 'PROCESSING')) {
        this.items.delete(id);
        this.recentOrder = this.recentOrder.filter((entry) => entry !== id);
        changed = true;
      }
    }
    if (!changed) return;
    this.refreshRunState(new Date().toISOString());
    this.notify();
  }

  async snapshotForUser(userId: string): Promise<AiCheckSnapshot> {
    const scope = await this.access.scope(userId);
    return this.snapshotForAccounts(scope.read);
  }

  snapshotForAccounts(readableAccountIds: string[]): AiCheckSnapshot {
    const visibleIds = new Set(readableAccountIds.map((id) => id.toLowerCase()));
    const counts = emptyCounts();
    let hasHidden = false;

    for (const item of this.items.values()) {
      if (item.accountId && !visibleIds.has(item.accountId.toLowerCase())) {
        hasHidden = true;
        continue;
      }
      counts.total++;
      switch (item.state) {
        case 'QUEUED':
          counts.queued++;
          break;
        case 'PROCESSING':
          counts.processing++;
          break;
        case 'SUGGESTED':
          counts.suggested++;
          break;
        case 'UNMATCHED':
          counts.unmatched++;
          break;
        case 'RETRYING':
          counts.retrying++;
          break;
        case 'REJECTED':
          counts.rejected++;
          break;
        case 'FAILED':
          counts.failed++;
          break;
      }
    }

    const recentItems: AiCheckPublicItem[] = [];
    for (let index = this.recentOrder.length - 1; index >= 0; index--) {
      const item = this.items.get(this.recentOrder[index]!);
      if (!item) continue;
      if (item.accountId && !visibleIds.has(item.accountId.toLowerCase())) continue;
      const { accountId: _accountId, ...publicItem } = item;
      recentItems.push(publicItem);
      if (recentItems.length >= RECENT_ITEM_LIMIT) break;
    }

    const status = counts.total === 0 && hasHidden && this.status !== 'IDLE'
      ? 'IDLE'
      : this.items.size === 0 && this.status === 'COMPLETED' && this.trigger === 'MANUAL'
        ? 'COMPLETED'
        : deriveRunStatus(counts, this.status);

    const isFinished = status === 'COMPLETED' || status === 'COMPLETED_WITH_ERRORS' || status === 'FAILED';
    const userLastError = counts.rejected > 0 || counts.retrying > 0 || counts.failed > 0 ? this.lastError : null;

    return {
      runId: status === 'IDLE' ? null : this.runId,
      status,
      trigger: status === 'IDLE' ? null : this.trigger,
      startedAt: status === 'IDLE' ? null : this.startedAt,
      updatedAt: status === 'IDLE' ? null : this.updatedAt,
      finishedAt: isFinished ? this.finishedAt ?? this.updatedAt : null,
      counts,
      lastError: userLastError,
      recentItems,
    };
  }

  private ensureRunStarted(now: string): void {
    if (!this.runId || this.status === 'IDLE') {
      this.runId = randomUUID();
      this.trigger ??= 'AUTO';
      this.startedAt = now;
      this.lastError = null;
    }
    this.finishedAt = null;
  }

  private touchRecent(id: string): void {
    this.recentOrder = [...this.recentOrder.filter((entry) => entry !== id), id].slice(-RECENT_ITEM_LIMIT * 2);
  }

  private refreshRunState(now: string): void {
    const counts = emptyCounts();
    for (const item of this.items.values()) {
      counts.total++;
      switch (item.state) {
        case 'QUEUED':
          counts.queued++;
          break;
        case 'PROCESSING':
          counts.processing++;
          break;
        case 'SUGGESTED':
          counts.suggested++;
          break;
        case 'UNMATCHED':
          counts.unmatched++;
          break;
        case 'RETRYING':
          counts.retrying++;
          break;
        case 'REJECTED':
          counts.rejected++;
          break;
        case 'FAILED':
          counts.failed++;
          break;
      }
    }
    this.status = deriveRunStatus(counts, this.status);
    this.updatedAt = now;
    if (this.status === 'COMPLETED' || this.status === 'COMPLETED_WITH_ERRORS' || this.status === 'FAILED') {
      this.finishedAt ??= now;
    } else {
      this.finishedAt = null;
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Subscribers handle their own transport errors.
      }
    }
  }
}
