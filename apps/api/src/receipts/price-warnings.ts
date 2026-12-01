import { Decimal } from 'decimal.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { NormalizedUnit, PriceAlertDirection, PriceAlertRuleKind } from '../generated/prisma/enums.js';
import { PRICE_WARNING_MIN_HISTORY, type PriceWarningSettings } from '../settings/price-warning-settings.js';
import { normalizedPriceObservation, priceLineFields } from './price-observation.js';

type PriceLine = Prisma.ReceiptItemGetPayload<{ select: typeof priceLineFields }>;

export interface ActivePriceAlertRule {
  id: string;
  kind: PriceAlertRuleKind;
  productId: string | null;
  categoryId: string | null;
  unit: NormalizedUnit | null;
  targetUnitPrice: Decimal | string | null;
  thresholdPercent: number | null;
  direction: PriceAlertDirection | null;
}

export interface PriceWarningPayload {
  [key: string]: string | number | string[] | null | undefined;
  productId: string;
  productVariantId: string | null;
  unit: NormalizedUnit;
  unitPrice: string;
  medianUnitPrice: string | null;
  purchaseCount: number;
  historyReceiptIds: string[];
  ruleId?: string | null;
  ruleKind?: PriceAlertRuleKind | null;
  targetUnitPrice?: string | null;
  direction?: PriceAlertDirection | null;
  thresholdPercent?: number | null;
}

function checkPercentDeviation(
  unitPrice: Decimal,
  median: Decimal,
  thresholdPercent: number,
  direction: PriceAlertDirection,
): boolean {
  const diff = unitPrice.minus(median);
  if (direction === 'UP' && diff.lte(0)) return false;
  if (direction === 'DOWN' && diff.gte(0)) return false;
  return diff.abs().times(100).gt(median.times(thresholdPercent));
}

export function evaluateRulesAgainstObservation(params: {
  productId: string;
  productVariantId: string | null;
  unit: NormalizedUnit;
  unitPrice: Decimal;
  productRules: ActivePriceAlertRule[];
  categoryRules: ActivePriceAlertRule[];
  settings: PriceWarningSettings;
  historyValues: Decimal[];
  historyReceiptIds: string[];
}): PriceWarningPayload | null {
  const {
    productId,
    productVariantId,
    unit,
    unitPrice,
    productRules,
    categoryRules,
    settings,
    historyValues,
    historyReceiptIds,
  } = params;

  const evaluateScope = (
    rules: ActivePriceAlertRule[],
  ): { handled: boolean; warning: PriceWarningPayload | null } => {
    if (!rules.length) return { handled: false, warning: null };
    if (rules.some((r) => r.kind === 'MUTE')) {
      return { handled: true, warning: null };
    }

    for (const rule of rules) {
      if (rule.kind === 'MAX_PRICE' && rule.unit === unit && rule.targetUnitPrice !== null) {
        const target = new Decimal(rule.targetUnitPrice.toString());
        if (unitPrice.gt(target)) {
          return {
            handled: true,
            warning: {
              productId,
              productVariantId,
              unit,
              unitPrice: unitPrice.toFixed(4),
              medianUnitPrice: null,
              purchaseCount: 0,
              historyReceiptIds: [],
              ruleId: rule.id,
              ruleKind: 'MAX_PRICE',
              targetUnitPrice: target.toFixed(4),
              direction: 'UP',
              thresholdPercent: null,
            },
          };
        }
      }
      if (rule.kind === 'MIN_PRICE' && rule.unit === unit && rule.targetUnitPrice !== null) {
        const target = new Decimal(rule.targetUnitPrice.toString());
        if (unitPrice.lte(target)) {
          return {
            handled: true,
            warning: {
              productId,
              productVariantId,
              unit,
              unitPrice: unitPrice.toFixed(4),
              medianUnitPrice: null,
              purchaseCount: 0,
              historyReceiptIds: [],
              ruleId: rule.id,
              ruleKind: 'MIN_PRICE',
              targetUnitPrice: target.toFixed(4),
              direction: 'DOWN',
              thresholdPercent: null,
            },
          };
        }
      }
    }

    const pctRule = rules.find((r) => r.kind === 'PERCENT_CHANGE');
    if (pctRule && pctRule.thresholdPercent !== null && pctRule.direction !== null) {
      if (historyValues.length < PRICE_WARNING_MIN_HISTORY) {
        return { handled: true, warning: null };
      }
      const sorted = [...historyValues].sort((a, b) => a.comparedTo(b));
      const middle = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 ? sorted[middle]! : sorted[middle - 1]!.plus(sorted[middle]!).div(2);
      if (!checkPercentDeviation(unitPrice, median, pctRule.thresholdPercent, pctRule.direction)) {
        return { handled: true, warning: null };
      }
      return {
        handled: true,
        warning: {
          productId,
          productVariantId,
          unit,
          unitPrice: unitPrice.toFixed(4),
          medianUnitPrice: median.toFixed(4),
          purchaseCount: sorted.length,
          historyReceiptIds,
          ruleId: pctRule.id,
          ruleKind: 'PERCENT_CHANGE',
          targetUnitPrice: null,
          direction: pctRule.direction,
          thresholdPercent: pctRule.thresholdPercent,
        },
      };
    }

    return { handled: false, warning: null };
  };

  // Precedence: Product rules -> Category rules -> Global Settings fallback
  const productOutcome = evaluateScope(productRules);
  if (productOutcome.handled) return productOutcome.warning;

  const categoryOutcome = evaluateScope(categoryRules);
  if (categoryOutcome.handled) return categoryOutcome.warning;

  // Global fallback
  if (historyValues.length < PRICE_WARNING_MIN_HISTORY) return null;
  const sorted = [...historyValues].sort((a, b) => a.comparedTo(b));
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle]! : sorted[middle - 1]!.plus(sorted[middle]!).div(2);
  if (!checkPercentDeviation(unitPrice, median, settings.thresholdPercent, 'BOTH')) return null;

  return {
    productId,
    productVariantId,
    unit,
    unitPrice: unitPrice.toFixed(4),
    medianUnitPrice: median.toFixed(4),
    purchaseCount: sorted.length,
    historyReceiptIds,
  };
}

export async function detectPriceWarning(
  tx: Prisma.TransactionClient,
  item: PriceLine & { productId: string; receiptId: string },
  issuedAt: Date,
  defaultUnit: NormalizedUnit | null,
  settings: PriceWarningSettings,
  categoryId: string | null = null,
): Promise<PriceWarningPayload | null> {
  const price = normalizedPriceObservation(item, defaultUnit);
  if (!price) return null;

  const rules = await tx.priceAlertRule.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      OR: [
        { productId: item.productId },
        ...(categoryId ? [{ categoryId }] : []),
      ],
    },
    select: {
      id: true,
      kind: true,
      productId: true,
      categoryId: true,
      unit: true,
      targetUnitPrice: true,
      thresholdPercent: true,
      direction: true,
    },
  });

  const productRules = rules.filter((r) => r.productId === item.productId);
  const categoryRules = categoryId ? rules.filter((r) => r.categoryId === categoryId) : [];

  // Short-circuit history query if product is muted or triggers a direct target rule
  if (productRules.some((r) => r.kind === 'MUTE')) return null;

  const history = await tx.receiptItem.findMany({
    where: {
      productId: item.productId,
      kind: 'ITEM',
      receiptId: { not: item.receiptId },
      receipt: { issuedAt: { lt: issuedAt }, status: { in: ['PROCESSED', 'NEEDS_REVIEW'] } },
    },
    select: { ...priceLineFields, receiptId: true },
    orderBy: [{ receipt: { issuedAt: 'desc' } }, { receiptId: 'desc' }, { position: 'asc' }],
  });

  const purchases = new Map<string, Decimal>();
  for (const row of history) {
    const previous = normalizedPriceObservation(row, defaultUnit);
    if (previous?.unit !== price.unit || purchases.has(row.receiptId)) continue;
    purchases.set(row.receiptId, previous.unitPrice);
    if (purchases.size === settings.historySize) break;
  }

  return evaluateRulesAgainstObservation({
    productId: item.productId,
    productVariantId: item.productVariant?.id ?? null,
    unit: price.unit,
    unitPrice: price.unitPrice,
    productRules,
    categoryRules,
    settings,
    historyValues: [...purchases.values()],
    historyReceiptIds: [...purchases.keys()],
  });
}
