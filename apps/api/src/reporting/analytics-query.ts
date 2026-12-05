import { Decimal } from 'decimal.js';
import type { Currency } from '../generated/prisma/enums.js';
import type { NormalizedUnit } from '../receipts/units.js';
import { round2, toMoneyString } from '../transactions/money.js';

export interface AnalyticsMonthCashFlow {
  month: string;
  incomeEur: Decimal;
  expenseEur: Decimal;
}

export interface AnalyticsBasketObservation {
  occurredOn: string; // YYYY-MM-DD
  merchantId: string;
  merchantName: string;
  productId: string;
  productName: string;
  brandName: string | null;
  unit: NormalizedUnit;
  unitPrice: Decimal;
}

export interface AnalyticsYoyCategoryInput {
  categoryId: string | null;
  nameEn: string | null;
  nameSk: string | null;
  priorEur: Decimal;
  currentEur: Decimal;
}

export interface AnalyticsProductPeriodRow {
  productId: string;
  productName: string;
  brandName: string | null;
  unit: NormalizedUnit;
  priorSpend: Decimal;
  priorQty: Decimal;
  currentSpend: Decimal;
  currentQty: Decimal;
}

export interface AnalyticsSavingsMonth {
  month: string;
  incomeEur: string;
  expenseEur: string;
  netEur: string;
  savingsRatePct: string | null;
}

export interface AnalyticsShopBasketRow {
  merchantId: string;
  merchantName: string;
  basketTotalEur: string;
  deltaVsCheapestEur: string;
  deltaPctVsCheapest: string;
  latestObservationDate: string;
}

export interface AnalyticsShopBasketItem {
  productId: string;
  productName: string;
  brandName: string | null;
  unit: NormalizedUnit;
  prices: { merchantId: string; unitPrice: string; occurredOn: string }[];
}

export interface AnalyticsYoyCategoryRow {
  categoryId: string | null;
  nameEn: string | null;
  nameSk: string | null;
  priorEur: string;
  currentEur: string;
  changeEur: string;
  changePct: string | null;
}

export interface AnalyticsVolumePriceRow {
  productId: string;
  productName: string;
  brandName: string | null;
  unit: NormalizedUnit;
  priorSpendEur: string;
  currentSpendEur: string;
  spendDeltaEur: string;
  priceEffectEur: string;
  volumeEffectEur: string;
}

export interface AnalyticsReport {
  asOf: string;
  financialHealth: {
    months: number;
    totalIncomeEur: string;
    totalExpenseEur: string;
    totalSavedEur: string;
    averageSavingsRatePct: string | null;
    liquidAssetsEur: string | null;
    earmarkedGoalsEur: string;
    emergencyGoalEur: string;
    unallocatedLiquidEur: string | null;
    avgMonthlyExpenseEur: string;
    emergencyRunwayMonths: string | null;
    unallocatedRunwayMonths: string | null;
    missingCurrencies: Currency[];
    series: AnalyticsSavingsMonth[];
  };
  shopBasket: {
    basketDays: number;
    sharedItemCount: number;
    cheapestMerchantId: string | null;
    maxSavingsEur: string;
    shops: AnalyticsShopBasketRow[];
    items: AnalyticsShopBasketItem[];
  };
  yoy: {
    prior: { from: string; to: string };
    current: { from: string; to: string };
    categories: AnalyticsYoyCategoryRow[];
    volumeVsPrice: {
      totalSpendDeltaEur: string;
      totalPriceEffectEur: string;
      totalVolumeEffectEur: string;
      products: AnalyticsVolumePriceRow[];
    };
  };
}

export function computeFinancialHealth(params: {
  months: string[];
  currentMonth: string;
  monthlyCashFlow: Map<string, AnalyticsMonthCashFlow>;
  liquidAssetsEur: string | null;
  earmarkedGoalsEur?: Decimal;
  emergencyGoalEur?: Decimal;
  missingCurrencies: Currency[];
}): AnalyticsReport['financialHealth'] {
  const {
    months,
    currentMonth,
    monthlyCashFlow,
    liquidAssetsEur,
    earmarkedGoalsEur = new Decimal(0),
    emergencyGoalEur = new Decimal(0),
    missingCurrencies,
  } = params;
  let totalIncome = new Decimal(0);
  let totalExpense = new Decimal(0);

  const series: AnalyticsSavingsMonth[] = months.map((month) => {
    const row = monthlyCashFlow.get(month);
    const inc = round2(row?.incomeEur ?? new Decimal(0));
    const exp = round2(row?.expenseEur ?? new Decimal(0));
    const net = round2(inc.minus(exp));
    totalIncome = totalIncome.plus(inc);
    totalExpense = totalExpense.plus(exp);
    const savingsRatePct = inc.gt(0) ? net.div(inc).times(100).toFixed(1) : null;
    return {
      month,
      incomeEur: toMoneyString(inc),
      expenseEur: toMoneyString(exp),
      netEur: toMoneyString(net),
      savingsRatePct,
    };
  });

  const totalSaved = round2(totalIncome.minus(totalExpense));
  const averageSavingsRatePct = totalIncome.gt(0)
    ? totalSaved.div(totalIncome).times(100).toFixed(1)
    : null;

  // Average monthly expense from up to last 3 completed months with spending > 0
  const completedExpenses = months
    .filter((m) => m < currentMonth)
    .map((m) => monthlyCashFlow.get(m)?.expenseEur ?? new Decimal(0))
    .filter((v) => v.gt(0));
  const runwayBasis = completedExpenses.length
    ? completedExpenses.slice(-3)
    : months.map((m) => monthlyCashFlow.get(m)?.expenseEur ?? new Decimal(0)).filter((v) => v.gt(0));

  const avgMonthlyExpense = runwayBasis.length
    ? round2(runwayBasis.reduce((sum, v) => sum.plus(v), new Decimal(0)).div(runwayBasis.length))
    : new Decimal(0);

  const emergencyRunwayMonths =
    liquidAssetsEur !== null && avgMonthlyExpense.gt(0)
      ? Decimal.max(0, new Decimal(liquidAssetsEur)).div(avgMonthlyExpense).toFixed(1)
      : null;

  const unallocatedLiquid =
    liquidAssetsEur !== null ? Decimal.max(0, new Decimal(liquidAssetsEur).minus(earmarkedGoalsEur)) : null;
  const unallocatedRunwayMonths =
    unallocatedLiquid !== null && avgMonthlyExpense.gt(0)
      ? unallocatedLiquid.div(avgMonthlyExpense).toFixed(1)
      : null;

  return {
    months: months.length,
    totalIncomeEur: toMoneyString(round2(totalIncome)),
    totalExpenseEur: toMoneyString(round2(totalExpense)),
    totalSavedEur: toMoneyString(totalSaved),
    averageSavingsRatePct,
    liquidAssetsEur,
    earmarkedGoalsEur: toMoneyString(round2(earmarkedGoalsEur)),
    emergencyGoalEur: toMoneyString(round2(emergencyGoalEur)),
    unallocatedLiquidEur: unallocatedLiquid !== null ? toMoneyString(round2(unallocatedLiquid)) : null,
    avgMonthlyExpenseEur: toMoneyString(avgMonthlyExpense),
    emergencyRunwayMonths,
    unallocatedRunwayMonths,
    missingCurrencies,
    series,
  };
}

export function computeShopBasket(
  basketDays: number,
  observations: AnalyticsBasketObservation[],
): AnalyticsReport['shopBasket'] {
  // Keep latest observation per (merchantId, productId:unit)
  const merchantNames = new Map<string, string>();
  const productMeta = new Map<string, { productId: string; productName: string; brandName: string | null; unit: NormalizedUnit }>();
  const latestByMerchant = new Map<string, Map<string, { unitPrice: Decimal; occurredOn: string }>>();

  for (const obs of observations) {
    if (obs.unitPrice.lte(0)) continue;
    merchantNames.set(obs.merchantId, obs.merchantName);
    const key = `${obs.productId}:${obs.unit}`;
    if (!productMeta.has(key)) {
      productMeta.set(key, {
        productId: obs.productId,
        productName: obs.productName,
        brandName: obs.brandName,
        unit: obs.unit,
      });
    }
    let mMap = latestByMerchant.get(obs.merchantId);
    if (!mMap) {
      mMap = new Map();
      latestByMerchant.set(obs.merchantId, mMap);
    }
    const existing = mMap.get(key);
    if (!existing || obs.occurredOn > existing.occurredOn) {
      mMap.set(key, { unitPrice: obs.unitPrice, occurredOn: obs.occurredOn });
    }
  }

  // Count how many shops observed each product key
  const keyShopCount = new Map<string, string[]>();
  for (const [merchantId, mMap] of latestByMerchant) {
    for (const key of mMap.keys()) {
      const list = keyShopCount.get(key) ?? [];
      list.push(merchantId);
      keyShopCount.set(key, list);
    }
  }

  const sharedKeys = [...keyShopCount.entries()]
    .filter(([, shops]) => shops.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([key]) => key);

  if (!sharedKeys.length) {
    return {
      basketDays,
      sharedItemCount: 0,
      cheapestMerchantId: null,
      maxSavingsEur: '0.00',
      shops: [],
      items: [],
    };
  }

  // Choose the top 2..6 shops that share the richest common basket.
  // Rank shops by how many sharedKeys they cover, then intersect the top shops' shared keys.
  const rankedMerchants = [...latestByMerchant.entries()]
    .map(([merchantId, mMap]) => ({
      merchantId,
      sharedCount: sharedKeys.filter((k) => mMap.has(k)).length,
    }))
    .filter((m) => m.sharedCount > 0)
    .sort((a, b) => b.sharedCount - a.sharedCount || a.merchantId.localeCompare(b.merchantId));

  if (rankedMerchants.length < 2) {
    return {
      basketDays,
      sharedItemCount: 0,
      cheapestMerchantId: null,
      maxSavingsEur: '0.00',
      shops: [],
      items: [],
    };
  }

  // Start with the top 2 shops' common items, then add any additional shops (up to 6) that cover all of them
  const topA = latestByMerchant.get(rankedMerchants[0]!.merchantId)!;
  const topB = latestByMerchant.get(rankedMerchants[1]!.merchantId)!;
  let commonKeys = sharedKeys.filter((k) => topA.has(k) && topB.has(k));

  // If top 2 somehow don't overlap, find the best overlapping pair
  if (!commonKeys.length) {
    let bestPair: [string, string] | null = null;
    let bestOverlap: string[] = [];
    for (let i = 0; i < rankedMerchants.length; i++) {
      for (let j = i + 1; j < rankedMerchants.length; j++) {
        const mA = latestByMerchant.get(rankedMerchants[i]!.merchantId)!;
        const mB = latestByMerchant.get(rankedMerchants[j]!.merchantId)!;
        const overlap = sharedKeys.filter((k) => mA.has(k) && mB.has(k));
        if (overlap.length > bestOverlap.length) {
          bestOverlap = overlap;
          bestPair = [rankedMerchants[i]!.merchantId, rankedMerchants[j]!.merchantId];
        }
      }
    }
    if (!bestPair || !bestOverlap.length) {
      return {
        basketDays,
        sharedItemCount: 0,
        cheapestMerchantId: null,
        maxSavingsEur: '0.00',
        shops: [],
        items: [],
      };
    }
    commonKeys = bestOverlap;
  }

  const eligibleMerchants = rankedMerchants
    .filter(({ merchantId }) => {
      const mMap = latestByMerchant.get(merchantId)!;
      return commonKeys.every((k) => mMap.has(k));
    })
    .slice(0, 6)
    .map((m) => m.merchantId);

  const shopTotals = eligibleMerchants
    .map((merchantId) => {
      const mMap = latestByMerchant.get(merchantId)!;
      let total = new Decimal(0);
      let latestDate = '';
      for (const key of commonKeys) {
        const entry = mMap.get(key)!;
        total = total.plus(entry.unitPrice);
        if (entry.occurredOn > latestDate) latestDate = entry.occurredOn;
      }
      return {
        merchantId,
        merchantName: merchantNames.get(merchantId)!,
        total: round2(total),
        latestObservationDate: latestDate,
      };
    })
    .sort((a, b) => a.total.comparedTo(b.total) || a.merchantName.localeCompare(b.merchantName));

  const cheapest = shopTotals[0]!;
  const mostExpensive = shopTotals[shopTotals.length - 1]!;
  const maxSavings = round2(mostExpensive.total.minus(cheapest.total));

  const shops: AnalyticsShopBasketRow[] = shopTotals.map((s) => {
    const delta = round2(s.total.minus(cheapest.total));
    const deltaPct = cheapest.total.gt(0) ? delta.div(cheapest.total).times(100).toFixed(1) : '0.0';
    return {
      merchantId: s.merchantId,
      merchantName: s.merchantName,
      basketTotalEur: toMoneyString(s.total),
      deltaVsCheapestEur: toMoneyString(delta),
      deltaPctVsCheapest: deltaPct,
      latestObservationDate: s.latestObservationDate,
    };
  });

  const items: AnalyticsShopBasketItem[] = commonKeys.slice(0, 25).map((key) => {
    const meta = productMeta.get(key)!;
    return {
      ...meta,
      prices: shops.map((s) => {
        const entry = latestByMerchant.get(s.merchantId)!.get(key)!;
        return {
          merchantId: s.merchantId,
          unitPrice: entry.unitPrice.toFixed(4),
          occurredOn: entry.occurredOn,
        };
      }),
    };
  });

  return {
    basketDays,
    sharedItemCount: commonKeys.length,
    cheapestMerchantId: cheapest.merchantId,
    maxSavingsEur: toMoneyString(maxSavings),
    shops,
    items,
  };
}

export function computeYoyAndVolumePrice(params: {
  prior: { from: string; to: string };
  current: { from: string; to: string };
  categoryRows: AnalyticsYoyCategoryInput[];
  productRows: AnalyticsProductPeriodRow[];
}): AnalyticsReport['yoy'] {
  const categories: AnalyticsYoyCategoryRow[] = params.categoryRows
    .map((c) => {
      const prior = round2(c.priorEur);
      const current = round2(c.currentEur);
      const change = round2(current.minus(prior));
      const changePct = prior.gt(0) ? change.div(prior).times(100).toFixed(1) : null;
      return {
        categoryId: c.categoryId,
        nameEn: c.nameEn,
        nameSk: c.nameSk,
        priorEur: toMoneyString(prior),
        currentEur: toMoneyString(current),
        changeEur: toMoneyString(change),
        changePct,
        _abs: change.abs(),
      };
    })
    .sort((a, b) => b._abs.comparedTo(a._abs))
    .map(({ _abs: _, ...rest }) => rest);

  let totalSpendDelta = new Decimal(0);
  let totalPriceEffect = new Decimal(0);
  let totalVolumeEffect = new Decimal(0);

  const products: AnalyticsVolumePriceRow[] = params.productRows
    .filter((p) => p.priorQty.gt(0) && p.currentQty.gt(0) && p.priorSpend.gt(0) && p.currentSpend.gt(0))
    .map((p) => {
      const p0 = p.priorSpend.div(p.priorQty);
      const p1 = p.currentSpend.div(p.currentQty);
      const priorSpend = round2(p.priorSpend);
      const currentSpend = round2(p.currentSpend);
      const spendDelta = round2(currentSpend.minus(priorSpend));
      // Exact identity: spendDelta === priceEffect + volumeEffect
      const priceEffect = round2(p1.minus(p0).times(p.priorQty));
      const volumeEffect = round2(spendDelta.minus(priceEffect));

      totalSpendDelta = totalSpendDelta.plus(spendDelta);
      totalPriceEffect = totalPriceEffect.plus(priceEffect);
      totalVolumeEffect = totalVolumeEffect.plus(volumeEffect);

      return {
        productId: p.productId,
        productName: p.productName,
        brandName: p.brandName,
        unit: p.unit,
        priorSpendEur: toMoneyString(priorSpend),
        currentSpendEur: toMoneyString(currentSpend),
        spendDeltaEur: toMoneyString(spendDelta),
        priceEffectEur: toMoneyString(priceEffect),
        volumeEffectEur: toMoneyString(volumeEffect),
        _abs: spendDelta.abs(),
      };
    })
    .sort((a, b) => b._abs.comparedTo(a._abs))
    .slice(0, 12)
    .map(({ _abs: _, ...rest }) => rest);

  return {
    prior: params.prior,
    current: params.current,
    categories,
    volumeVsPrice: {
      totalSpendDeltaEur: toMoneyString(round2(totalSpendDelta)),
      totalPriceEffectEur: toMoneyString(round2(totalPriceEffect)),
      totalVolumeEffectEur: toMoneyString(round2(totalVolumeEffect)),
      products,
    },
  };
}
