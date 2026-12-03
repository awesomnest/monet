import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { AccountAccessService } from '../accounts/account-access.service.js';
import { AiProviderError } from './ai-provider.js';
import { AiCheckRealtimeService } from './ai-check-realtime.service.js';

function createService() {
  const access = {
    scope: vi.fn(async (userId: string) => ({
      see: [userId === 'user-a' ? 'acc-a' : 'acc-b'],
      read: [userId === 'user-a' ? 'acc-a' : 'acc-b'],
      write: [],
      owned: [],
    })),
  } as unknown as AccountAccessService;
  return new AiCheckRealtimeService(access);
}

describe('AiCheckRealtimeService', () => {
  it('tracks queued, processing, suggested, unmatched, and account-scoped snapshots', async () => {
    const service = createService();
    const listener = vi.fn();
    const stop = service.subscribe(listener);

    const runId = service.recordQueued('MANUAL', [
      { id: 'item-1', receiptId: 'rec-1', accountId: 'acc-a', rawName: 'MLIEKO 1L', merchantName: 'Lidl' },
      { id: 'item-2', receiptId: 'rec-1', accountId: 'acc-a', rawName: 'ROZOK', merchantName: 'Lidl' },
      { id: 'item-3', receiptId: 'rec-2', accountId: 'acc-b', rawName: 'PRIVATE ITEM', merchantName: 'Billa' },
    ]);
    expect(runId).toBeTruthy();

    const snapQueuedA = await service.snapshotForUser('user-a');
    expect(snapQueuedA.status).toBe('QUEUED');
    expect(snapQueuedA.counts).toEqual({
      total: 2,
      queued: 2,
      processing: 0,
      suggested: 0,
      unmatched: 0,
      retrying: 0,
      rejected: 0,
      failed: 0,
    });

    const snapQueuedB = await service.snapshotForUser('user-b');
    expect(snapQueuedB.counts.total).toBe(1);
    expect(snapQueuedB.recentItems).toEqual([]);

    service.markProcessing([
      { id: 'item-1', receiptId: 'rec-1', accountId: 'acc-a', rawName: 'MLIEKO 1L', merchantName: 'Lidl' },
      { id: 'item-2', receiptId: 'rec-1', accountId: 'acc-a', rawName: 'ROZOK', merchantName: 'Lidl' },
    ]);
    expect((await service.snapshotForUser('user-a')).status).toBe('RUNNING');

    service.markSuggested(
      { id: 'item-1', receiptId: 'rec-1', accountId: 'acc-a', rawName: 'MLIEKO 1L', merchantName: 'Lidl' },
      'AI',
      { productName: 'Mlieko 1L', confidence: 0.94 },
    );
    service.markUnmatched(
      { id: 'item-2', receiptId: 'rec-1', accountId: 'acc-a', rawName: 'ROZOK', merchantName: 'Lidl' },
      'AI',
    );
    service.markSuggested(
      { id: 'item-3', receiptId: 'rec-2', accountId: 'acc-b', rawName: 'PRIVATE ITEM', merchantName: 'Billa' },
      'LOCAL',
      { productName: 'Private', confidence: 1 },
    );

    const finalA = await service.snapshotForUser('user-a');
    expect(finalA.status).toBe('COMPLETED');
    expect(finalA.finishedAt).toBeTruthy();
    expect(finalA.counts).toEqual({
      total: 2,
      queued: 0,
      processing: 0,
      suggested: 1,
      unmatched: 1,
      retrying: 0,
      rejected: 0,
      failed: 0,
    });
    expect(finalA.recentItems.map((item) => item.inboxItemId)).toEqual(['item-2', 'item-1']);
    expect(finalA.recentItems[1]).toMatchObject({
      state: 'SUGGESTED',
      source: 'AI',
      productName: 'Mlieko 1L',
      confidence: 0.94,
    });
    expect(listener).toHaveBeenCalled();
    stop();
  });

  it('classifies rejected, retrying/rate-limited, and failed batch errors accurately', async () => {
    const service = createService();
    const seedA = { id: 'item-1', receiptId: 'rec-1', accountId: null, rawName: 'A', merchantName: null };
    const seedB = { id: 'item-2', receiptId: 'rec-1', accountId: null, rawName: 'B', merchantName: null };
    const seedC = { id: 'item-3', receiptId: 'rec-1', accountId: null, rawName: 'C', merchantName: null };

    service.recordQueued('MANUAL', [seedA, seedB]);
    service.markProcessing([seedA, seedB]);
    service.markBatchFailed([seedA], new AiProviderError('AI_PROVIDER_REJECTED', false, false), true);
    service.markBatchFailed([seedB], new AiProviderError('AI_PROVIDER_UNAVAILABLE', true, true, true), true);

    const retryingSnap = service.snapshotForAccounts([]);
    expect(retryingSnap.status).toBe('RETRYING');
    expect(retryingSnap.counts.rejected).toBe(1);
    expect(retryingSnap.counts.retrying).toBe(1);
    expect(retryingSnap.lastError).toEqual({ code: 'AI_PROVIDER_UNAVAILABLE', rateLimited: true });

    service.recordQueued('MANUAL', [seedA, seedC]);
    service.markSuggested(seedC, 'AI', { productName: 'Prod C', confidence: 0.9 });
    service.markBatchFailed([seedA], new AiProviderError('AI_PROVIDER_REJECTED', false, false), false);

    const mixedSnap = service.snapshotForAccounts([]);
    expect(mixedSnap.status).toBe('COMPLETED_WITH_ERRORS');
    expect(mixedSnap.counts.suggested).toBe(1);
    expect(mixedSnap.counts.rejected).toBe(1);
    expect(mixedSnap.lastError).toEqual({ code: 'AI_PROVIDER_REJECTED' });
  });
});
