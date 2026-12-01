import { Decimal } from 'decimal.js';
import type { NormalizedUnit } from '../receipts/units.js';
import { toMoneyString } from '../transactions/money.js';
import type { InflationPeriodWindow, InflationPreset } from './reporting.dto.js';

export interface InflationObservation {
  occurredOn: string; // YYYY-MM-DD
  productId: string;
  productName: string;
  brandName: string | null;
  categoryId: string | null;
  categoryNameEn: string | null;
  categoryNameSk: string | null;
  unit: NormalizedUnit;
  effectiveTotal: Decimal;
  normalizedQty: Decimal;
}

export interface InflationProductRow {
  productId: string;
  productName: string;
  brandName: string | null;
  categoryId: string | null;
  categoryNameEn: string | null;
  categoryNameSk: string | null;
  unit: NormalizedUnit;
  baseUnitPrice: string;
  compareUnitPrice: string;
  changePct: string;
  weightPct: string;
  weightedContributionPct: string;
  baseSpendEur: string;
  compareSpendEur: string;
}

export interface InflationCategoryRow {
  categoryId: string | null;
  nameEn: string | null;
  nameSk: string | null;
  inflationPct: string;
  baseSpendEur: string;
  compareSpendEur: string;
  matchedProductCount: number;
}

export interface InflationSeriesPoint {
  month: string;
  indexValue: string;
  inflationPct: string;
  observedProductCount: number;
}

export interface InflationReport {
  preset: InflationPreset;
  base: { from: string; to: string };
  compare: { from: string; to: string };
  summary: {
    inflationPct: string | null;
    indexValue: string | null;
    matchedProductCount: number;
    coveragePct: string;
    baseBasketSpendEur: string;
    compareBasketSpendEur: string;
    totalMappedCompareSpendEur: string;
  };
  series: InflationSeriesPoint[];
  categories: InflationCategoryRow[];
  topDrivers: InflationProductRow[];
  topDrops: InflationProductRow[];
}

interface PeriodBucket {
  productId: string;
  productName: string;
  brandName: string | null;
  categoryId: string | null;
  categoryNameEn: string | null;
  categoryNameSk: string | null;
  unit: NormalizedUnit;
  spend: Decimal;
  qty: Decimal;
}

function addObservation(map: Map<string, PeriodBucket>, key: string, obs: InflationObservation) {
  const existing = map.get(key);
  if (existing) {
    existing.spend = existing.spend.plus(obs.effectiveTotal);
    existing.qty = existing.qty.plus(obs.normalizedQty);
  } else {
    map.set(key, {
      productId: obs.productId,
      productName: obs.productName,
      brandName: obs.brandName,
      categoryId: obs.categoryId,
      categoryNameEn: obs.categoryNameEn,
      categoryNameSk: obs.categoryNameSk,
      unit: obs.unit,
      spend: obs.effectiveTotal,
      qty: obs.normalizedQty,
    });
  }
}

export function computeInflationReport(params: {
  preset: InflationPreset;
  base: InflationPeriodWindow;
  compare: InflationPeriodWindow;
  months: string[];
  observations: InflationObservation[];
}): InflationReport {
  const { preset, base, compare, months, observations } = params;
  const baseMap = new Map<string, PeriodBucket>();
  const compareMap = new Map<string, PeriodBucket>();
  const monthlyMap = new Map<string, Map<string, { spend: Decimal; qty: Decimal }>>();

  let totalMappedCompareSpend = new Decimal(0);

  for (const obs of observations) {
    if (obs.effectiveTotal.lte(0) || obs.normalizedQty.lte(0)) continue;
    const key = `${obs.productId}:${obs.unit}`;
    if (obs.occurredOn >= base.fromDate && obs.occurredOn <= base.toDate) {
      addObservation(baseMap, key, obs);
    }
    if (obs.occurredOn >= compare.fromDate && obs.occurredOn <= compare.toDate) {
      addObservation(compareMap, key, obs);
      totalMappedCompareSpend = totalMappedCompareSpend.plus(obs.effectiveTotal);
    }
    const ym = obs.occurredOn.slice(0, 7);
    let monthBuckets = monthlyMap.get(ym);
    if (!monthBuckets) {
      monthBuckets = new Map();
      monthlyMap.set(ym, monthBuckets);
    }
    const mb = monthBuckets.get(key);
    if (mb) {
      mb.spend = mb.spend.plus(obs.effectiveTotal);
      mb.qty = mb.qty.plus(obs.normalizedQty);
    } else {
      monthBuckets.set(key, { spend: obs.effectiveTotal, qty: obs.normalizedQty });
    }
  }

  const matchedKeys: string[] = [];
  let baseBasketSpend = new Decimal(0);
  let compareBasketSpend = new Decimal(0);

  for (const [key, baseBucket] of baseMap) {
    const compareBucket = compareMap.get(key);
    if (!compareBucket) continue;
    matchedKeys.push(key);
    baseBasketSpend = baseBasketSpend.plus(baseBucket.spend);
    compareBasketSpend = compareBasketSpend.plus(compareBucket.spend);
  }

  if (!matchedKeys.length || baseBasketSpend.lte(0)) {
    return {
      preset,
      base: { from: base.from, to: base.to },
      compare: { from: compare.from, to: compare.to },
      summary: {
        inflationPct: null,
        indexValue: null,
        matchedProductCount: 0,
        coveragePct: '0.0',
        baseBasketSpendEur: '0.00',
        compareBasketSpendEur: '0.00',
        totalMappedCompareSpendEur: toMoneyString(totalMappedCompareSpend),
      },
      series: [],
      categories: [],
      topDrivers: [],
      topDrops: [],
    };
  }

  let weightedIndexSum = new Decimal(0);
  const items: {
    key: string;
    basePrice: Decimal;
    weight: Decimal;
    changePct: Decimal;
    contributionPct: Decimal;
    row: InflationProductRow;
    baseSpend: Decimal;
    compareSpend: Decimal;
    priceRelative: Decimal;
  }[] = [];

  for (const key of matchedKeys) {
    const b = baseMap.get(key)!;
    const c = compareMap.get(key)!;
    const basePrice = b.spend.div(b.qty);
    const comparePrice = c.spend.div(c.qty);
    const priceRelative = comparePrice.div(basePrice);
    const changePct = priceRelative.minus(1).times(100);
    const weight = b.spend.div(baseBasketSpend);
    const contributionPct = weight.times(changePct);
    weightedIndexSum = weightedIndexSum.plus(weight.times(priceRelative));

    items.push({
      key,
      basePrice,
      weight,
      changePct,
      contributionPct,
      baseSpend: b.spend,
      compareSpend: c.spend,
      priceRelative,
      row: {
        productId: b.productId,
        productName: b.productName,
        brandName: b.brandName,
        categoryId: b.categoryId,
        categoryNameEn: b.categoryNameEn,
        categoryNameSk: b.categoryNameSk,
        unit: b.unit,
        baseUnitPrice: basePrice.toFixed(4),
        compareUnitPrice: comparePrice.toFixed(4),
        changePct: changePct.toFixed(1),
        weightPct: weight.times(100).toFixed(1),
        weightedContributionPct: contributionPct.toFixed(2),
        baseSpendEur: toMoneyString(b.spend),
        compareSpendEur: toMoneyString(c.spend),
      },
    });
  }

  const indexValue = weightedIndexSum.times(100);
  const inflationPct = indexValue.minus(100);
  const coveragePct = totalMappedCompareSpend.gt(0)
    ? compareBasketSpend.div(totalMappedCompareSpend).times(100)
    : new Decimal(0);

  // Category breakdown (weighted by base spend within each category)
  const categoryAgg = new Map<
    string,
    {
      categoryId: string | null;
      nameEn: string | null;
      nameSk: string | null;
      baseSpend: Decimal;
      compareSpend: Decimal;
      weightedRelativeSum: Decimal;
      count: number;
    }
  >();

  for (const item of items) {
    const catKey = item.row.categoryId ?? '__uncategorized__';
    const existing = categoryAgg.get(catKey);
    if (existing) {
      existing.baseSpend = existing.baseSpend.plus(item.baseSpend);
      existing.compareSpend = existing.compareSpend.plus(item.compareSpend);
      existing.weightedRelativeSum = existing.weightedRelativeSum.plus(item.baseSpend.times(item.priceRelative));
      existing.count += 1;
    } else {
      categoryAgg.set(catKey, {
        categoryId: item.row.categoryId,
        nameEn: item.row.categoryNameEn,
        nameSk: item.row.categoryNameSk,
        baseSpend: item.baseSpend,
        compareSpend: item.compareSpend,
        weightedRelativeSum: item.baseSpend.times(item.priceRelative),
        count: 1,
      });
    }
  }

  const categories: InflationCategoryRow[] = [...categoryAgg.values()]
    .sort((a, b) => b.baseSpend.comparedTo(a.baseSpend))
    .map((cat) => {
      const catInflation = cat.weightedRelativeSum.div(cat.baseSpend).minus(1).times(100);
      return {
        categoryId: cat.categoryId,
        nameEn: cat.nameEn,
        nameSk: cat.nameSk,
        inflationPct: catInflation.toFixed(1),
        baseSpendEur: toMoneyString(cat.baseSpend),
        compareSpendEur: toMoneyString(cat.compareSpend),
        matchedProductCount: cat.count,
      };
    });

  const topDrivers = items
    .filter((i) => i.changePct.gt(0))
    .sort((a, b) => b.contributionPct.comparedTo(a.contributionPct))
    .slice(0, 10)
    .map((i) => i.row);

  const topDrops = items
    .filter((i) => i.changePct.lt(0))
    .sort((a, b) => a.contributionPct.comparedTo(b.contributionPct))
    .slice(0, 10)
    .map((i) => i.row);

  // Monthly index series (Laspeyres with carry-forward of last observed price from base period onward)
  const runningPrices = new Map<string, Decimal>(items.map((item) => [item.key, item.basePrice]));
  const series: InflationSeriesPoint[] = [];

  for (const month of months) {
    const monthBuckets = monthlyMap.get(month);
    let observedCount = 0;
    if (monthBuckets) {
      for (const item of items) {
        const mb = monthBuckets.get(item.key);
        if (mb && mb.qty.gt(0)) {
          runningPrices.set(item.key, mb.spend.div(mb.qty));
          observedCount += 1;
        }
      }
    }
    if (observedCount === 0 && series.length === 0) continue;

    let monthIndex = new Decimal(0);
    for (const item of items) {
      const currentPrice = runningPrices.get(item.key) ?? item.basePrice;
      monthIndex = monthIndex.plus(item.weight.times(currentPrice.div(item.basePrice)));
    }
    const idx = monthIndex.times(100);
    series.push({
      month,
      indexValue: idx.toFixed(1),
      inflationPct: idx.minus(100).toFixed(1),
      observedProductCount: observedCount,
    });
  }

  return {
    preset,
    base: { from: base.from, to: base.to },
    compare: { from: compare.from, to: compare.to },
    summary: {
      inflationPct: inflationPct.toFixed(1),
      indexValue: indexValue.toFixed(1),
      matchedProductCount: items.length,
      coveragePct: coveragePct.toFixed(1),
      baseBasketSpendEur: toMoneyString(baseBasketSpend),
      compareBasketSpendEur: toMoneyString(compareBasketSpend),
      totalMappedCompareSpendEur: toMoneyString(totalMappedCompareSpend),
    },
    series,
    categories,
    topDrivers,
    topDrops,
  };
}
