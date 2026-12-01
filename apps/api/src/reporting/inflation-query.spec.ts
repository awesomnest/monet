import 'reflect-metadata';
import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { computeInflationReport, type InflationObservation } from './inflation-query.js';
import { inflationWindows } from './reporting.dto.js';

describe('inflationWindows', () => {
  it('computes YoY 3-month comparison window by default', () => {
    const win = inflationWindows({}, '2026-11-26');
    expect(win.preset).toBe('yoy');
    expect(win.base).toEqual({ from: '2025-09', to: '2025-11', fromDate: '2025-09-01', toDate: '2025-11-30' });
    expect(win.compare).toEqual({ from: '2026-09', to: '2026-11', fromDate: '2026-09-01', toDate: '2026-11-26' });
    expect(win.months).toHaveLength(15);
  });

  it('rejects partial or inverted custom windows', () => {
    expect(() => inflationWindows({ preset: 'custom', baseFrom: '2025-01' }, '2026-11-26')).toThrow();
    expect(() =>
      inflationWindows(
        { preset: 'custom', baseFrom: '2025-05', baseTo: '2025-02', compareFrom: '2026-01', compareTo: '2026-02' },
        '2026-11-26',
      ),
    ).toThrow();
  });
});

describe('computeInflationReport', () => {
  it('computes expenditure-weighted Laspeyres inflation, coverage %, category rollups, and drivers/drops', () => {
    const win = inflationWindows(
      { preset: 'custom', baseFrom: '2025-01', baseTo: '2025-01', compareFrom: '2026-01', compareTo: '2026-01' },
      '2026-11-26',
    );
    const observations: InflationObservation[] = [
      // Milk: base spend 80.00 (80 L @ 1.00/L), compare spend 96.00 (80 L @ 1.20/L) -> +20.0%, weight 80%
      {
        occurredOn: '2025-01-10', productId: 'milk', productName: 'Milk', brandName: null,
        categoryId: 'dairy', categoryNameEn: 'Dairy', categoryNameSk: 'Mliečne',
        unit: 'L', effectiveTotal: new Decimal('80.00'), normalizedQty: new Decimal('80'),
      },
      {
        occurredOn: '2026-01-10', productId: 'milk', productName: 'Milk', brandName: null,
        categoryId: 'dairy', categoryNameEn: 'Dairy', categoryNameSk: 'Mliečne',
        unit: 'L', effectiveTotal: new Decimal('96.00'), normalizedQty: new Decimal('80'),
      },
      // Salt: base spend 20.00 (20 kg @ 1.00/kg), compare spend 18.00 (20 kg @ 0.90/kg) -> -10.0%, weight 20%
      {
        occurredOn: '2025-01-15', productId: 'salt', productName: 'Salt', brandName: null,
        categoryId: 'pantry', categoryNameEn: 'Pantry', categoryNameSk: 'Špajza',
        unit: 'KG', effectiveTotal: new Decimal('20.00'), normalizedQty: new Decimal('20'),
      },
      {
        occurredOn: '2026-01-15', productId: 'salt', productName: 'Salt', brandName: null,
        categoryId: 'pantry', categoryNameEn: 'Pantry', categoryNameSk: 'Špajza',
        unit: 'KG', effectiveTotal: new Decimal('18.00'), normalizedQty: new Decimal('20'),
      },
      // One-off item in compare period only (not matched -> reduces coverage %)
      {
        occurredOn: '2026-01-20', productId: 'cake', productName: 'Cake', brandName: null,
        categoryId: 'pantry', categoryNameEn: 'Pantry', categoryNameSk: 'Špajza',
        unit: 'PIECE', effectiveTotal: new Decimal('86.00'), normalizedQty: new Decimal('1'),
      },
    ];

    const report = computeInflationReport({ ...win, observations });
    // 0.80 * 20% + 0.20 * (-10%) = +14.0%, index = 114.0
    // Matched compare spend = 96 + 18 = 114; total mapped compare spend = 200 -> coverage = 57.0%
    expect(report.summary).toEqual({
      inflationPct: '14.0',
      indexValue: '114.0',
      matchedProductCount: 2,
      coveragePct: '57.0',
      baseBasketSpendEur: '100.00',
      compareBasketSpendEur: '114.00',
      totalMappedCompareSpendEur: '200.00',
    });
    expect(report.categories).toEqual([
      {
        categoryId: 'dairy', nameEn: 'Dairy', nameSk: 'Mliečne',
        inflationPct: '20.0', baseSpendEur: '80.00', compareSpendEur: '96.00', matchedProductCount: 1,
      },
      {
        categoryId: 'pantry', nameEn: 'Pantry', nameSk: 'Špajza',
        inflationPct: '-10.0', baseSpendEur: '20.00', compareSpendEur: '18.00', matchedProductCount: 1,
      },
    ]);
    expect(report.topDrivers).toHaveLength(1);
    expect(report.topDrivers[0]).toMatchObject({
      productId: 'milk', baseUnitPrice: '1.0000', compareUnitPrice: '1.2000',
      changePct: '20.0', weightPct: '80.0', weightedContributionPct: '16.00',
    });
    expect(report.topDrops).toHaveLength(1);
    expect(report.topDrops[0]).toMatchObject({
      productId: 'salt', baseUnitPrice: '1.0000', compareUnitPrice: '0.9000',
      changePct: '-10.0', weightPct: '20.0', weightedContributionPct: '-2.00',
    });
    expect(report.series[0]).toMatchObject({ month: '2025-01', indexValue: '100.0', inflationPct: '0.0' });
    expect(report.series[report.series.length - 1]).toMatchObject({ month: '2026-01', indexValue: '114.0', inflationPct: '14.0' });
  });

  it('returns null inflation cleanly when no repeat products exist', () => {
    const win = inflationWindows(
      { preset: 'custom', baseFrom: '2025-01', baseTo: '2025-01', compareFrom: '2026-01', compareTo: '2026-01' },
      '2026-11-26',
    );
    const report = computeInflationReport({ ...win, observations: [] });
    expect(report.summary.inflationPct).toBeNull();
    expect(report.summary.indexValue).toBeNull();
    expect(report.summary.matchedProductCount).toBe(0);
  });
});
