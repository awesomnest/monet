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

  it('matches cross-merchant confirmed ItemMappings with diacritic/size-stripped normalization at confidence 1', async () => {
    const prisma = {
      itemMapping: {
        findMany: vi.fn(async () => [
          {
            merchantId: 'merchant-tesco',
            normalizedName: 'kecup jemny 500 g',
            productId: 'prod-ketchup',
            productVariantId: 'var-500',
            product: {
              id: 'prod-ketchup',
              name: 'Kečup',
              variants: [
                { id: 'var-500', sizeAmount: new Decimal('0.5'), sizeUnit: 'KG' },
                { id: 'var-900', sizeAmount: new Decimal('0.9'), sizeUnit: 'KG' },
              ],
            },
            productVariant: { id: 'var-500', sizeAmount: new Decimal('0.5'), sizeUnit: 'KG' },
          },
        ]),
      },
      product: { findMany: vi.fn(async () => []) },
      $queryRaw: vi.fn(async () => []),
    };
    const service = new Service({} as never, prisma as never, {} as never, {} as never) as unknown as {
      localSuggestionsForChunk: (
        chunk: Array<Array<{
          id: string;
          rawName: string;
          quantity: string;
          merchantId: string | null;
          merchantName: string | null;
          receiptId: string;
          accountId: string | null;
        }>>,
      ) => Promise<Map<string, { suggestion: { confidence: number; productId?: string; productVariantId?: string }; productName?: string }>>;
    };

    const hits = await service.localSuggestionsForChunk([
      [{
        id: 'inbox-1',
        rawName: 'KEČUP JEMNÝ 500G',
        quantity: '1',
        merchantId: 'merchant-lidl',
        merchantName: 'Lidl',
        receiptId: 'rec-1',
        accountId: 'acc-1',
      }],
    ]);

    const match = hits.get('merchant-lidl\0kečup jemný 500g');
    expect(match?.suggestion).toEqual({
      confidence: 1,
      productId: 'prod-ketchup',
      productVariantId: 'var-500',
    });
  });

  it('recovers canonical descriptors into variant when matching a general product in catalogueSuggestion', async () => {
    const service = new Service({} as never, {} as never, {} as never, {} as never) as unknown as {
      catalogueSuggestion: (
        classification: {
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
        rawName?: string,
      ) => Promise<{ suggestion: { productId?: string; variant?: { name: string; sizeAmount: string; sizeUnit: string } } } | null>;
    };

    const tx = {
      category: {
        findMany: vi.fn(async () => []),
      },
      product: {
        findMany: vi.fn(async () => [{ id: 'prod-ketchup', name: 'Kečup', category: { nameSk: 'Potraviny' } }]),
      },
      productVariant: {
        findMany: vi.fn(async () => []),
      },
    };

    const result = await service.catalogueSuggestion(
      {
        productName: 'Kečup jemný',
        categoryName: 'Potraviny',
        categoryNameSk: null,
        categoryNameEn: null,
        parentCategoryName: null,
        defaultUnit: 'KG',
        variant: null,
        confidence: 0.92,
      },
      tx,
      'KECUP JEMNY 500 G',
    );

    expect(result?.suggestion.productId).toBe('prod-ketchup');
    expect(result?.suggestion.variant).toEqual({
      name: 'Jemný',
      sizeAmount: '1',
      sizeUnit: 'KG',
    });

    const sized = await service.catalogueSuggestion(
      {
        productName: 'Kečup jemný',
        categoryName: 'Potraviny',
        categoryNameSk: null,
        categoryNameEn: null,
        parentCategoryName: null,
        defaultUnit: 'KG',
        variant: { name: '500g', sizeAmount: '0.5', sizeUnit: 'KG' },
        confidence: 0.92,
      },
      tx,
    );
    expect(sized?.suggestion.productId).toBe('prod-ketchup');
    expect(sized?.suggestion.variant).toEqual({
      name: 'Jemný 500g',
      sizeAmount: '0.5',
      sizeUnit: 'KG',
    });
  });

  it('sub-chunks >18 unique AI items and attaches weighed/parsedSize + household examples', async () => {
    const fetchBodies: Array<{ messages: { role: string; content: string }[] }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { role: string; content: string }[] };
      fetchBodies.push(body);
      const userJson = JSON.parse(body.messages[1]!.content) as { groups: Array<{ items: Array<{ index: number }> }> };
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify(userJson.groups.flatMap((group) => group.items).map((item) => ({ index: item.index, classification: null }))),
          },
        }],
      });
    }));

    const rows = Array.from({ length: 20 }, (_, i) => ({
      id: `inbox-${i}`,
      rawName: i === 0 ? 'BANANY VOLNE' : i === 1 ? 'MLIEKO 1 L' : `UNKNOWN ITEM ${i}`,
      quantity: i === 0 ? '0.45' : '1',
      merchantId: 'merchant-1',
      merchantName: 'Tesco',
      receiptId: 'rec-1',
      accountId: 'acc-1',
    }));
    const updatedAt = new Date('2026-12-01T00:00:00Z');
    const revision = updatedAt.toISOString();

    const prisma = {
      setting: {
        findUnique: vi.fn(async () => ({
          key: 'ai',
          value: {
            aiProvider: 'OPENAI',
            aiModel: 'gpt-4.1-mini',
            aiBatchSize: 100,
            aiReasoningMode: 'BALANCED',
            aiCatalogueLanguage: 'SK',
          },
          updatedAt,
        })),
      },
      $queryRaw: vi.fn()
        .mockResolvedValueOnce(rows)
        .mockResolvedValue([]),
      category: { findMany: vi.fn(async () => []) },
      product: { findMany: vi.fn(async () => []) },
      itemMapping: {
        findMany: vi.fn()
          .mockResolvedValueOnce([{
            normalizedName: 'kecup jemny',
            updatedAt,
            merchant: { name: 'Tesco' },
            product: { name: 'Kečup', category: { nameSk: 'Potraviny' } },
            productVariant: { name: 'Jemný', sizeAmount: new Decimal('0.5'), sizeUnit: 'KG' },
          }])
          .mockResolvedValue([]),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          $queryRaw: vi.fn(async () => [{ updatedAt }]),
          inboxItem: { update: vi.fn() },
        })),
    };

    const config = {
      get: vi.fn((key: string) => (key === 'OPENAI_API_KEY' ? 'sk-test' : undefined)),
    };
    const inboxService = {
      recordProductClassification: vi.fn(async () => undefined),
    };
    const receiptsService = {
      lockReceipt: vi.fn(async () => undefined),
    };

    try {
      const service = new Service(
        config as never,
        prisma as never,
        inboxService as never,
        receiptsService as never,
      );
      await service.processBatch(rows.map((r) => r.id), revision, new AbortController().signal, false);

      expect(fetchBodies).toHaveLength(2);
      const firstBatch = JSON.parse(fetchBodies[0]!.messages[1]!.content) as {
        groups: Array<{ items: Array<{ weighed?: boolean; parsedSize?: { amount: string; unit: string } }> }>;
      };
      const secondBatch = JSON.parse(fetchBodies[1]!.messages[1]!.content) as {
        groups: Array<{ items: unknown[] }>;
      };
      const firstItems = firstBatch.groups.flatMap((group) => group.items);
      const secondItems = secondBatch.groups.flatMap((group) => group.items);
      expect(firstItems).toHaveLength(18);
      expect(secondItems).toHaveLength(2);
      expect(firstItems[0]!.weighed).toBe(true);
      expect(firstItems[1]!.parsedSize).toEqual({ amount: '1', unit: 'L' });
      expect(fetchBodies[0]!.messages[0]!.content).toContain('"kecup jemny" @ Tesco -> product "Kečup"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

