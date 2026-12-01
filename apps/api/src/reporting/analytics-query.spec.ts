import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  computeFinancialHealth,
  computeShopBasket,
  computeYoyAndVolumePrice,
  type AnalyticsMonthCashFlow,
} from './analytics-query.js';

describe('computeFinancialHealth', () => {
  it('computes savings rate and emergency fund runway accurately', () => {
    const cashFlow = new Map<string, AnalyticsMonthCashFlow>([
      ['2026-08', { month: '2026-08', incomeEur: new Decimal('2000.00'), expenseEur: new Decimal('1500.00') }],
      ['2026-09', { month: '2026-09', incomeEur: new Decimal('2000.00'), expenseEur: new Decimal('1500.00') }],
      ['2026-10', { month: '2026-10', incomeEur: new Decimal('2000.00'), expenseEur: new Decimal('1500.00') }],
    ]);

    const health = computeFinancialHealth({
      months: ['2026-08', '2026-09', '2026-10', '2026-11'],
      currentMonth: '2026-11',
      monthlyCashFlow: cashFlow,
      liquidAssetsEur: '9000.00',
      missingCurrencies: [],
    });

    expect(health.averageSavingsRatePct).toBe('25.0');
    expect(health.avgMonthlyExpenseEur).toBe('1500.00');
    expect(health.emergencyRunwayMonths).toBe('6.0');
    expect(health.series[0]).toMatchObject({ month: '2026-08', savingsRatePct: '25.0', netEur: '500.00' });
    expect(health.series[3]).toMatchObject({ month: '2026-11', savingsRatePct: null });
  });

  it('returns null runway when liquid assets lack exchange rates', () => {
    const health = computeFinancialHealth({
      months: ['2026-10', '2026-11'],
      currentMonth: '2026-11',
      monthlyCashFlow: new Map([
        ['2026-10', { month: '2026-10', incomeEur: new Decimal('1000.00'), expenseEur: new Decimal('800.00') }],
      ]),
      liquidAssetsEur: null,
      missingCurrencies: ['USD'],
    });
    expect(health.emergencyRunwayMonths).toBeNull();
    expect(health.missingCurrencies).toEqual(['USD']);
  });
});

describe('computeShopBasket', () => {
  it('ranks shops by shared common basket and computes exact savings delta', () => {
    const basket = computeShopBasket(180, [
      { occurredOn: '2026-10-01', merchantId: 'lidl', merchantName: 'Lidl', productId: 'milk', productName: 'Milk', brandName: null, unit: 'L', unitPrice: new Decimal('1.00') },
      { occurredOn: '2026-10-02', merchantId: 'lidl', merchantName: 'Lidl', productId: 'bread', productName: 'Bread', brandName: null, unit: 'PIECE', unitPrice: new Decimal('2.00') },
      { occurredOn: '2026-10-03', merchantId: 'tesco', merchantName: 'Tesco', productId: 'milk', productName: 'Milk', brandName: null, unit: 'L', unitPrice: new Decimal('1.20') },
      { occurredOn: '2026-10-04', merchantId: 'tesco', merchantName: 'Tesco', productId: 'bread', productName: 'Bread', brandName: null, unit: 'PIECE', unitPrice: new Decimal('2.30') },
    ]);

    expect(basket.sharedItemCount).toBe(2);
    expect(basket.cheapestMerchantId).toBe('lidl');
    expect(basket.maxSavingsEur).toBe('0.50');
    expect(basket.shops).toEqual([
      { merchantId: 'lidl', merchantName: 'Lidl', basketTotalEur: '3.00', deltaVsCheapestEur: '0.00', deltaPctVsCheapest: '0.0', latestObservationDate: '2026-10-02' },
      { merchantId: 'tesco', merchantName: 'Tesco', basketTotalEur: '3.50', deltaVsCheapestEur: '0.50', deltaPctVsCheapest: '16.7', latestObservationDate: '2026-10-04' },
    ]);
  });
});

describe('computeYoyAndVolumePrice', () => {
  it('decomposes spend delta exactly into price effect + volume effect', () => {
    const yoy = computeYoyAndVolumePrice({
      prior: { from: '2025-09', to: '2025-11' },
      current: { from: '2026-09', to: '2026-11' },
      categoryRows: [
        { categoryId: 'dairy', nameEn: 'Dairy', nameSk: 'Mliečne', priorEur: new Decimal('100.00'), currentEur: new Decimal('125.00') },
      ],
      productRows: [
        // Milk: 10L @ 1.00 (€10) -> 12L @ 1.25 (€15) => delta +€5.00 = Price +€2.50 + Volume +€2.50
        {
          productId: 'milk', productName: 'Milk', brandName: null, unit: 'L',
          priorSpend: new Decimal('10.00'), priorQty: new Decimal('10'),
          currentSpend: new Decimal('15.00'), currentQty: new Decimal('12'),
        },
      ],
    });

    expect(yoy.categories[0]).toMatchObject({ changeEur: '25.00', changePct: '25.0' });
    expect(yoy.volumeVsPrice).toMatchObject({
      totalSpendDeltaEur: '5.00',
      totalPriceEffectEur: '2.50',
      totalVolumeEffectEur: '2.50',
    });
    expect(yoy.volumeVsPrice.products[0]).toMatchObject({
      productId: 'milk',
      spendDeltaEur: '5.00',
      priceEffectEur: '2.50',
      volumeEffectEur: '2.50',
    });
  });
});
