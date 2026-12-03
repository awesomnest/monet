import { createHmac } from 'node:crypto';
import { Decimal } from 'decimal.js';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/app-config.js';
import type { PrismaService } from '../prisma/prisma.module.js';
import { FoodPricesService } from './food-prices.service.js';

const productId = '653faf32-10ad-4b04-b3cf-4272d86c8748';
const alternativeProduct = '653faf32-10ad-4b04-b3cf-4272d86c8749';
const newerDate = new Date('2026-03-02');
const olderDate = new Date('2026-03-01');
const cursorSecret = 'price-cursor-test-secret-not-for-production';

function mockPrices() {
  const snapshot = vi.fn().mockResolvedValue([{ fingerprint: 'revision-a', count: 2, first: olderDate, last: newerDate, lineIds: ['newer', 'older'] }]);
  const findMany = vi.fn().mockResolvedValue([
    {
      id: 'older',
      rawName: 'Mlieko 1 l',
      quantity: new Decimal('0.5'),
      totalPrice: new Decimal('1'),
      reviewedTotalPrice: null,
      productVariant: null,
      receivedDiscounts: [],
      product: { defaultUnit: null },
      receipt: { currency: 'EUR', occurredOn: olderDate },
    },
    {
      id: 'newer',
      rawName: 'Maslo',
      quantity: new Decimal('1'),
      totalPrice: new Decimal('3.49'),
      reviewedTotalPrice: null,
      productVariant: { id: 'variant', productId, sizeAmount: new Decimal('0.25'), sizeUnit: 'KG' },
      receivedDiscounts: [{ amount: new Decimal('1.20') }],
      product: { defaultUnit: 'KG' },
      receipt: { currency: 'EUR', occurredOn: newerDate },
    },
  ]);
  const prisma = { $transaction: vi.fn(async (run) => run({ $queryRaw: snapshot, receiptItem: { findMany } })) };
  const config = { get: () => cursorSecret };
  const service = new FoodPricesService(prisma as unknown as PrismaService, config as unknown as AppConfig);
  return { service, snapshot, findMany, prisma };
}

describe('food price pages', () => {
  it('orders rows by the snapshot, exposes only the price contract, and marks ambiguous unit observations', async () => {
    const { service, prisma } = mockPrices();
    const page = await service.page(productId, undefined, 2);
    expect(page.items).toEqual([
      {
        productId, comparableUnitPrice: '9.1600', currency: 'EUR', unit: 'KG', packageSize: '0.250',
        purchaseDate: '2026-03-02', coverageCount: 2, coverageFrom: '2026-03-01', coverageTo: '2026-03-02',
        comparability: 'comparable',
      },
      {
        productId, comparableUnitPrice: null, currency: 'EUR', unit: null, packageSize: null,
        purchaseDate: '2026-03-01', coverageCount: 2, coverageFrom: '2026-03-01', coverageTo: '2026-03-02',
        comparability: 'incomparable',
      },
    ]);
    expect(page.nextCursor).toBeNull();
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
  });

  it('resumes the same watermark and rejects changed snapshots, tampering, or a different product', async () => {
    const { service, snapshot } = mockPrices();
    const first = await service.page(productId, undefined, 1);
    expect(first.nextCursor).toBeTruthy();
    const cursor = first.nextCursor!;
    await expect(service.page(alternativeProduct, cursor, 1)).rejects.toMatchObject({ status: 400 });
    await expect(service.page(productId, `${cursor}x`, 1)).rejects.toMatchObject({ status: 400 });
    snapshot.mockResolvedValueOnce([{ fingerprint: 'revision-a', count: 2, first: olderDate, last: newerDate, lineIds: ['older'] }]);
    const second = await service.page(productId, cursor, 1);
    expect(second.items.map((row) => row.purchaseDate)).toEqual(['2026-03-01']);
    expect(second.snapshotWatermark).toBe(first.snapshotWatermark);
    expect(second.nextCursor).toBeNull();
    snapshot.mockResolvedValueOnce([{ fingerprint: 'revision-b', count: 1, first: olderDate, last: olderDate, lineIds: [] }]);
    await expect(service.page(productId, cursor, 1)).rejects.toMatchObject({ status: 409 });
  });

  it('marks a whole-count purchase with no established unit as unknown', async () => {
    const { service, snapshot, findMany } = mockPrices();
    snapshot.mockResolvedValueOnce([{ fingerprint: 'revision-a', count: 1, first: olderDate, last: olderDate, lineIds: ['unknown'] }]);
    findMany.mockResolvedValueOnce([{
      id: 'unknown', rawName: 'Maslo', quantity: new Decimal('1'), totalPrice: new Decimal('3.49'),
      reviewedTotalPrice: null, productVariant: null, receivedDiscounts: [], product: { defaultUnit: null },
      receipt: { currency: 'EUR', occurredOn: olderDate },
    }]);
    const page = await service.page(productId);
    expect(page.items[0]).toMatchObject({ comparability: 'unknown', comparableUnitPrice: null, packageSize: null, unit: null });
  });

  it('rejects signed cursors with invalid JSON or metadata before accessing the database', async () => {
    const { service, prisma } = mockPrices();
    for (const body of ['{', 'null', JSON.stringify({ productId, watermark: 'a', offset: 1 })]) {
      const payload = Buffer.from(body).toString('base64url');
      const signature = createHmac('sha256', cursorSecret)
        .update(`monet.food.prices.v1.cursor:${payload}`).digest('base64url');
      await expect(service.page(productId, `${payload}.${signature}`)).rejects.toMatchObject({
        status: 400, response: { error: 'INVALID_FOOD_PRICE_CURSOR' },
      });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
