import { Decimal } from 'decimal.js';
import type { NormalizedUnit } from '../generated/prisma/client.js';

export type PriceSourceKind = 'RECEIPT' | 'LEAFLET';

export interface OptimizerItemInput {
  id: string;
  label: string;
  productId: string | null;
  quantity: Decimal;
  unit: NormalizedUnit | null;
}

export interface OptimizerPriceObservation {
  merchantId: string;
  merchantName: string;
  productId: string;
  unit: NormalizedUnit | null;
  unitPrice: Decimal;
  source: PriceSourceKind;
  observedOn: string;
  validTo?: string | null;
  loyaltyProgram?: string | null;
}

export interface ItemMerchantQuote {
  merchantId: string;
  merchantName: string;
  unit: NormalizedUnit | null;
  unitPrice: string;
  estimatedLineTotal: string;
  source: PriceSourceKind;
  observedOn: string;
  validTo: string | null;
  loyaltyProgram: string | null;
}

export interface ItemBestPriceSummary {
  itemId: string;
  label: string;
  productId: string;
  quantity: string;
  unit: NormalizedUnit | null;
  bestOffer: ItemMerchantQuote | null;
  offers: ItemMerchantQuote[];
}

export interface SingleShopPlan {
  merchantId: string;
  merchantName: string;
  coveredCount: number;
  totalPricedCount: number;
  coveragePct: string;
  estimatedTotalEur: string;
  deltaVsCheapestEur: string;
  promoCount: number;
  missingItemIds: string[];
  lines: {
    itemId: string;
    label: string;
    estimatedLineTotal: string;
    unitPrice: string;
    source: PriceSourceKind;
    loyaltyProgram: string | null;
    validTo: string | null;
  }[];
}

export interface SplitShopPlan {
  coveredCount: number;
  totalPricedCount: number;
  estimatedTotalEur: string;
  savingsVsBestSingleEur: string;
  shops: {
    merchantId: string;
    merchantName: string;
    subtotalEur: string;
    itemIds: string[];
  }[];
}

export interface ShoppingOptimizationResult {
  totalItemCount: number;
  pricedItemCount: number;
  unpricedItemIds: string[];
  itemBestPrices: ItemBestPriceSummary[];
  singleShopRanking: SingleShopPlan[];
  bestSplitPlan: SplitShopPlan | null;
}

interface InternalQuote {
  merchantId: string;
  merchantName: string;
  unit: NormalizedUnit | null;
  unitPrice: Decimal;
  lineTotal: Decimal;
  source: PriceSourceKind;
  observedOn: string;
  validTo: string | null;
  loyaltyProgram: string | null;
}

function unitsCompatible(itemUnit: NormalizedUnit | null, obsUnit: NormalizedUnit | null): number {
  // Returns match priority: 2 = exact unit match, 1 = compatible fallback, 0 = mismatch
  if (itemUnit === null) return 1;
  if (obsUnit === itemUnit) return 2;
  if (obsUnit === null) return 1;
  return 0;
}

function selectBestForMerchant(
  item: OptimizerItemInput,
  candidates: OptimizerPriceObservation[],
): InternalQuote | null {
  let best: { priority: number; quote: InternalQuote } | null = null;
  for (const obs of candidates) {
    const priority = unitsCompatible(item.unit, obs.unit);
    if (priority === 0) continue;
    const lineTotal = obs.unitPrice.mul(item.quantity).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const quote: InternalQuote = {
      merchantId: obs.merchantId,
      merchantName: obs.merchantName,
      unit: obs.unit,
      unitPrice: obs.unitPrice,
      lineTotal,
      source: obs.source,
      observedOn: obs.observedOn,
      validTo: obs.validTo ?? null,
      loyaltyProgram: obs.loyaltyProgram ?? null,
    };
    if (!best) {
      best = { priority, quote };
      continue;
    }
    // Prefer higher unit compatibility first; then lower unit price; then LEAFLET over RECEIPT on tie; then newer date
    if (priority > best.priority) {
      best = { priority, quote };
    } else if (priority === best.priority) {
      const cmp = quote.unitPrice.comparedTo(best.quote.unitPrice);
      if (
        cmp < 0 ||
        (cmp === 0 && quote.source === 'LEAFLET' && best.quote.source !== 'LEAFLET') ||
        (cmp === 0 && quote.source === best.quote.source && quote.observedOn > best.quote.observedOn)
      ) {
        best = { priority, quote };
      }
    }
  }
  return best?.quote ?? null;
}

function toPublicQuote(q: InternalQuote): ItemMerchantQuote {
  return {
    merchantId: q.merchantId,
    merchantName: q.merchantName,
    unit: q.unit,
    unitPrice: q.unitPrice.toFixed(4),
    estimatedLineTotal: q.lineTotal.toFixed(2),
    source: q.source,
    observedOn: q.observedOn,
    validTo: q.validTo,
    loyaltyProgram: q.loyaltyProgram,
  };
}

/**
 * Pure decimal.js cheapest-shop optimizer combining latest post-Clubcard net
 * receipt prices and active promotional leaflet offers.
 */
export function optimizeShoppingList(
  items: OptimizerItemInput[],
  observations: OptimizerPriceObservation[],
): ShoppingOptimizationResult {
  const byProduct = new Map<string, OptimizerPriceObservation[]>();
  for (const obs of observations) {
    const arr = byProduct.get(obs.productId) ?? [];
    arr.push(obs);
    byProduct.set(obs.productId, arr);
  }

  const unpricedItemIds: string[] = [];
  const itemBestPrices: ItemBestPriceSummary[] = [];
  const itemQuotesByMerchant = new Map<string, Map<string, InternalQuote>>();
  const merchantNames = new Map<string, string>();
  const pricedItemMeta = new Map<string, OptimizerItemInput>();

  for (const item of items) {
    if (!item.productId) {
      unpricedItemIds.push(item.id);
      continue;
    }
    const productObs = byProduct.get(item.productId) ?? [];
    const byMerchant = new Map<string, OptimizerPriceObservation[]>();
    for (const obs of productObs) {
      merchantNames.set(obs.merchantId, obs.merchantName);
      const list = byMerchant.get(obs.merchantId) ?? [];
      list.push(obs);
      byMerchant.set(obs.merchantId, list);
    }

    const quotes: InternalQuote[] = [];
    const merchantQuoteMap = new Map<string, InternalQuote>();
    for (const [merchantId, mObs] of byMerchant.entries()) {
      const selected = selectBestForMerchant(item, mObs);
      if (selected) {
        quotes.push(selected);
        merchantQuoteMap.set(merchantId, selected);
      }
    }

    if (!quotes.length) {
      unpricedItemIds.push(item.id);
      continue;
    }

    quotes.sort(
      (a, b) =>
        a.lineTotal.comparedTo(b.lineTotal) ||
        a.unitPrice.comparedTo(b.unitPrice) ||
        (a.source === 'LEAFLET' ? -1 : 1) - (b.source === 'LEAFLET' ? -1 : 1) ||
        a.merchantName.localeCompare(b.merchantName),
    );

    pricedItemMeta.set(item.id, item);
    itemQuotesByMerchant.set(item.id, merchantQuoteMap);
    const publicOffers = quotes.map(toPublicQuote);
    itemBestPrices.push({
      itemId: item.id,
      label: item.label,
      productId: item.productId,
      quantity: item.quantity.toString(),
      unit: item.unit,
      bestOffer: publicOffers[0] ?? null,
      offers: publicOffers,
    });
  }

  const pricedIds = [...pricedItemMeta.keys()];
  const pricedItemCount = pricedIds.length;

  const merchantIds = [...merchantNames.keys()];
  const rawSinglePlans: {
    merchantId: string;
    merchantName: string;
    coveredCount: number;
    estimatedTotal: Decimal;
    promoCount: number;
    missingItemIds: string[];
    lines: SingleShopPlan['lines'];
  }[] = [];

  for (const merchantId of merchantIds) {
    let estimatedTotal = new Decimal(0);
    let promoCount = 0;
    const missingItemIds: string[] = [];
    const lines: SingleShopPlan['lines'] = [];

    for (const itemId of pricedIds) {
      const quote = itemQuotesByMerchant.get(itemId)?.get(merchantId);
      if (!quote) {
        missingItemIds.push(itemId);
        continue;
      }
      estimatedTotal = estimatedTotal.plus(quote.lineTotal);
      if (quote.source === 'LEAFLET') promoCount += 1;
      lines.push({
        itemId,
        label: pricedItemMeta.get(itemId)!.label,
        estimatedLineTotal: quote.lineTotal.toFixed(2),
        unitPrice: quote.unitPrice.toFixed(4),
        source: quote.source,
        loyaltyProgram: quote.loyaltyProgram,
        validTo: quote.validTo,
      });
    }

    if (!lines.length) continue;
    rawSinglePlans.push({
      merchantId,
      merchantName: merchantNames.get(merchantId)!,
      coveredCount: lines.length,
      estimatedTotal,
      promoCount,
      missingItemIds,
      lines,
    });
  }

  rawSinglePlans.sort(
    (a, b) =>
      b.coveredCount - a.coveredCount ||
      a.estimatedTotal.comparedTo(b.estimatedTotal) ||
      a.merchantName.localeCompare(b.merchantName),
  );

  const baselineTotal = rawSinglePlans[0]?.estimatedTotal ?? new Decimal(0);
  const singleShopRanking: SingleShopPlan[] = rawSinglePlans.map((p) => ({
    merchantId: p.merchantId,
    merchantName: p.merchantName,
    coveredCount: p.coveredCount,
    totalPricedCount: pricedItemCount,
    coveragePct:
      pricedItemCount > 0
        ? new Decimal(p.coveredCount).mul(100).div(pricedItemCount).toFixed(1)
        : '0.0',
    estimatedTotalEur: p.estimatedTotal.toFixed(2),
    deltaVsCheapestEur: p.estimatedTotal.minus(baselineTotal).toFixed(2),
    promoCount: p.promoCount,
    missingItemIds: p.missingItemIds,
    lines: p.lines,
  }));

  // Optional 2-shop split plan when it improves coverage OR saves money at >= best single coverage
  let bestSplitPlan: SplitShopPlan | null = null;
  if (rawSinglePlans.length >= 2 && pricedItemCount >= 2) {
    const bestSingle = rawSinglePlans[0]!;
    let bestPair: {
      coveredCount: number;
      total: Decimal;
      savings: Decimal;
      shopA: { merchantId: string; merchantName: string; subtotal: Decimal; itemIds: string[] };
      shopB: { merchantId: string; merchantName: string; subtotal: Decimal; itemIds: string[] };
    } | null = null;

    const topCandidates = rawSinglePlans.slice(0, 15);
    for (let i = 0; i < topCandidates.length; i += 1) {
      for (let j = i + 1; j < topCandidates.length; j += 1) {
        const a = topCandidates[i]!;
        const b = topCandidates[j]!;
        let subtotalA = new Decimal(0);
        let subtotalB = new Decimal(0);
        const itemsA: string[] = [];
        const itemsB: string[] = [];

        for (const itemId of pricedIds) {
          const qA = itemQuotesByMerchant.get(itemId)?.get(a.merchantId);
          const qB = itemQuotesByMerchant.get(itemId)?.get(b.merchantId);
          if (!qA && !qB) continue;
          if (qA && (!qB || qA.lineTotal.lte(qB.lineTotal))) {
            subtotalA = subtotalA.plus(qA.lineTotal);
            itemsA.push(itemId);
          } else if (qB) {
            subtotalB = subtotalB.plus(qB.lineTotal);
            itemsB.push(itemId);
          }
        }

        if (!itemsA.length || !itemsB.length) continue;
        const coveredCount = itemsA.length + itemsB.length;
        const total = subtotalA.plus(subtotalB);
        if (coveredCount < bestSingle.coveredCount) continue;
        const savings =
          coveredCount === bestSingle.coveredCount
            ? bestSingle.estimatedTotal.minus(total)
            : new Decimal(0);
        if (coveredCount === bestSingle.coveredCount && savings.lte(0)) continue;

        if (
          !bestPair ||
          coveredCount > bestPair.coveredCount ||
          (coveredCount === bestPair.coveredCount && total.lt(bestPair.total))
        ) {
          bestPair = {
            coveredCount,
            total,
            savings,
            shopA: { merchantId: a.merchantId, merchantName: a.merchantName, subtotal: subtotalA, itemIds: itemsA },
            shopB: { merchantId: b.merchantId, merchantName: b.merchantName, subtotal: subtotalB, itemIds: itemsB },
          };
        }
      }
    }

    if (bestPair) {
      bestSplitPlan = {
        coveredCount: bestPair.coveredCount,
        totalPricedCount: pricedItemCount,
        estimatedTotalEur: bestPair.total.toFixed(2),
        savingsVsBestSingleEur: bestPair.savings.toFixed(2),
        shops: [bestPair.shopA, bestPair.shopB]
          .sort((x, y) => y.subtotal.comparedTo(x.subtotal))
          .map((s) => ({
            merchantId: s.merchantId,
            merchantName: s.merchantName,
            subtotalEur: s.subtotal.toFixed(2),
            itemIds: s.itemIds,
          })),
      };
    }
  }

  return {
    totalItemCount: items.length,
    pricedItemCount,
    unpricedItemIds,
    itemBestPrices,
    singleShopRanking,
    bestSplitPlan,
  };
}
