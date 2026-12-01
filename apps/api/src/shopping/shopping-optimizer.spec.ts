import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { optimizeShoppingList } from './shopping-optimizer.js';

describe('shopping-optimizer', () => {
  it('ranks single shops by coverage then lowest total and recommends 2-shop split when it saves money', () => {
    const items = [
      { id: 'i1', label: 'Maslo', productId: 'p-butter', quantity: new Decimal('2'), unit: 'PIECE' as const },
      { id: 'i2', label: 'Káva', productId: 'p-coffee', quantity: new Decimal('1'), unit: 'KG' as const },
      { id: 'i3', label: 'Ručný poznámkový bod', productId: null, quantity: new Decimal('1'), unit: null },
    ];
    const observations = [
      // Lidl: Butter 2.00 (4.00), Coffee 14.00 => 18.00
      {
        merchantId: 'm-lidl',
        merchantName: 'Lidl',
        productId: 'p-butter',
        unit: 'PIECE' as const,
        unitPrice: new Decimal('2.0000'),
        source: 'RECEIPT' as const,
        observedOn: '2026-04-01',
      },
      {
        merchantId: 'm-lidl',
        merchantName: 'Lidl',
        productId: 'p-coffee',
        unit: 'KG' as const,
        unitPrice: new Decimal('14.0000'),
        source: 'RECEIPT' as const,
        observedOn: '2026-04-01',
      },
      // Tesco: Butter 2.50 (5.00), Coffee 10.50 via Clubcard LEAFLET => 15.50
      {
        merchantId: 'm-tesco',
        merchantName: 'Tesco',
        productId: 'p-butter',
        unit: 'PIECE' as const,
        unitPrice: new Decimal('2.5000'),
        source: 'RECEIPT' as const,
        observedOn: '2026-04-02',
      },
      {
        merchantId: 'm-tesco',
        merchantName: 'Tesco',
        productId: 'p-coffee',
        unit: 'KG' as const,
        unitPrice: new Decimal('13.5000'),
        source: 'RECEIPT' as const,
        observedOn: '2026-04-02',
      },
      {
        merchantId: 'm-tesco',
        merchantName: 'Tesco',
        productId: 'p-coffee',
        unit: 'KG' as const,
        unitPrice: new Decimal('10.5000'),
        source: 'LEAFLET' as const,
        observedOn: '2026-04-10',
        validTo: '2026-04-16',
        loyaltyProgram: 'Clubcard',
      },
    ];

    const res = optimizeShoppingList(items, observations);
    expect(res.totalItemCount).toBe(3);
    expect(res.pricedItemCount).toBe(2);
    expect(res.unpricedItemIds).toEqual(['i3']);

    // Cheapest single shop is Tesco (15.50 vs Lidl 18.00) thanks to active Clubcard leaflet!
    expect(res.singleShopRanking[0]).toMatchObject({
      merchantId: 'm-tesco',
      coveredCount: 2,
      estimatedTotalEur: '15.50',
      deltaVsCheapestEur: '0.00',
      promoCount: 1,
    });
    expect(res.singleShopRanking[1]).toMatchObject({
      merchantId: 'm-lidl',
      coveredCount: 2,
      estimatedTotalEur: '18.00',
      deltaVsCheapestEur: '2.50',
      promoCount: 0,
    });

    // Splitting Lidl (Butter 4.00) + Tesco (Coffee 10.50) = 14.50, saving 1.00 EUR!
    expect(res.bestSplitPlan).toMatchObject({
      coveredCount: 2,
      estimatedTotalEur: '14.50',
      savingsVsBestSingleEur: '1.00',
    });
    expect(res.itemBestPrices.find((x) => x.itemId === 'i2')?.bestOffer).toMatchObject({
      merchantId: 'm-tesco',
      source: 'LEAFLET',
      loyaltyProgram: 'Clubcard',
      validTo: '2026-04-16',
    });
  });

  it('ignores incompatible units and omits split plan when one shop already wins every item', () => {
    const items = [
      { id: 'i1', label: 'Mlieko', productId: 'p-milk', quantity: new Decimal('2'), unit: 'L' as const },
      { id: 'i2', label: 'Chlieb', productId: 'p-bread', quantity: new Decimal('1'), unit: 'PIECE' as const },
    ];
    const observations = [
      {
        merchantId: 'm-kaufland',
        merchantName: 'Kaufland',
        productId: 'p-milk',
        unit: 'L' as const,
        unitPrice: new Decimal('0.8900'),
        source: 'RECEIPT' as const,
        observedOn: '2026-04-05',
      },
      {
        merchantId: 'm-kaufland',
        merchantName: 'Kaufland',
        productId: 'p-bread',
        unit: 'PIECE' as const,
        unitPrice: new Decimal('1.2900'),
        source: 'RECEIPT' as const,
        observedOn: '2026-04-05',
      },
      {
        merchantId: 'm-billa',
        merchantName: 'Billa',
        productId: 'p-milk',
        unit: 'KG' as const, // incompatible unit!
        unitPrice: new Decimal('0.5000'),
        source: 'RECEIPT' as const,
        observedOn: '2026-04-05',
      },
      {
        merchantId: 'm-billa',
        merchantName: 'Billa',
        productId: 'p-bread',
        unit: 'PIECE' as const,
        unitPrice: new Decimal('1.5900'),
        source: 'RECEIPT' as const,
        observedOn: '2026-04-05',
      },
    ];

    const res = optimizeShoppingList(items, observations);
    expect(res.singleShopRanking[0]).toMatchObject({
      merchantId: 'm-kaufland',
      coveredCount: 2,
      estimatedTotalEur: '3.07',
    });
    expect(res.singleShopRanking[1]).toMatchObject({
      merchantId: 'm-billa',
      coveredCount: 1,
      missingItemIds: ['i1'],
    });
    expect(res.bestSplitPlan).toBeNull();
  });
});
