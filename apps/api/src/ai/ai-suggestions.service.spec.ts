import { Decimal } from 'decimal.js';
import { describe, expect, it, vi } from 'vitest';
import type { AiSuggestionsService } from './ai-suggestions.service.js';
import { AiSuggestionsService as Service } from './ai-suggestions.service.js';

describe('AiSuggestionsService helpers', () => {
  it('ranks promptProducts by batch token overlap, usage count, and recency', async () => {
    const findMany = vi.fn(async () => [
      { name: 'Voda', updatedAt: new Date('2026-12-01T00:00:00Z'), _count: { receiptItems: 2 } },
      { name: 'Kapsička', updatedAt: new Date('2026-12-01T00:00:00Z'), _count: { receiptItems: 1 } },
      { name: 'Chlieb', updatedAt: new Date('2026-12-02T00:00:00Z'), _count: { receiptItems: 15 } },
      { name: 'Syr', updatedAt: new Date('2026-12-03T00:00:00Z'), _count: { receiptItems: 0 } },
    ]);
    const service = new Service(
      {} as never,
      { product: { findMany } } as never,
      {} as never,
      {} as never,
    ) as unknown as {
      promptProducts: (rawNames?: string[]) => Promise<string[]>;
    };

    const ordered = await service.promptProducts(['HELLO KAPSICKA 100G', 'KRALOVSKY SYR']);
    expect(ordered).toEqual(['Kapsička', 'Syr', 'Chlieb', 'Voda']);
  });

  it('matches existing product variants case- and diacritics-insensitively in catalogueSuggestion', async () => {
    const service = new Service(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ) as unknown as {
      catalogueSuggestion: (
        classification: Parameters<AiSuggestionsService['processBatch']> extends never ? never : {
          productName: string;
          categoryName: string | null;
          categoryNameSk: string | null;
          categoryNameEn: string | null;
          parentCategoryName: string | null;
          defaultUnit: 'KG' | 'L' | 'PIECE' | null;
          variant: { name: string; sizeAmount: string; sizeUnit: 'KG' | 'L' | 'PIECE' } | null;
          confidence: number;
        },
        tx: unknown,
      ) => Promise<{ suggestion: { productId?: string; productVariantId?: string; variant?: unknown } } | null>;
    };

    const tx = {
      product: {
        findMany: vi.fn(async () => [{ id: 'prod-cheese', name: 'Syr' }]),
      },
      productVariant: {
        findMany: vi.fn(async () => [
          { id: 'var-royal', name: 'Kráľovský syr', sizeAmount: new Decimal('1'), sizeUnit: 'PIECE' },
        ]),
      },
    };

    const result = await service.catalogueSuggestion(
      {
        productName: 'syr',
        categoryName: 'Syry',
        categoryNameSk: null,
        categoryNameEn: null,
        parentCategoryName: null,
        defaultUnit: 'PIECE',
        variant: { name: 'KRALOVSKY SYR', sizeAmount: '1', sizeUnit: 'PIECE' },
        confidence: 0.93,
      },
      tx,
    );

    expect(result?.suggestion).toMatchObject({
      productId: 'prod-cheese',
      productVariantId: 'var-royal',
    });
    expect(result?.suggestion.variant).toBeUndefined();
  });

  it('resets only OPEN AI_SUGGESTION items without touching DISMISSED rows when includeOpenSuggestions is true', async () => {
    const deleteMany = vi.fn(async () => ({ count: 1 }));
    const createMany = vi.fn(async () => ({ count: 1 }));
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const queryRaw = vi.fn(async () => [{ entityId: 'line-1' }]);
    const executeRaw = vi.fn(async () => 2);

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<number>) =>
        fn({
          $queryRaw: queryRaw,
          $executeRaw: executeRaw,
          inboxItem: { deleteMany, createMany, updateMany },
        }),
      ),
    };

    const service = new Service({} as never, prisma as never, {} as never, {} as never);
    const count = await service.resetPendingForManualCheck(true);

    expect(count).toBe(2);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        type: 'AI_SUGGESTION',
        status: 'OPEN',
        entityType: 'RECEIPT_ITEM',
        entityId: { in: ['line-1'] },
      },
    });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        type: 'UNKNOWN_PRODUCT',
        entityType: 'RECEIPT_ITEM',
        entityId: { in: ['line-1'] },
      },
      data: expect.objectContaining({ status: 'OPEN', resolvedAt: null, resolvedBy: null }),
    }));
  });
});
