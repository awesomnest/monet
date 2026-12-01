import { Decimal } from 'decimal.js';
import type { Prisma } from '../generated/prisma/client.js';
import { normalizePrice, sizeFromName, type NormalizedUnit } from './units.js';

export const priceLineFields = {
  rawName: true,
  quantity: true,
  totalPrice: true,
  reviewedTotalPrice: true,
  productVariant: { select: { id: true, sizeAmount: true, sizeUnit: true } },
  receivedDiscounts: { select: { amount: true } },
} as const;

type PriceLine = Prisma.ReceiptItemGetPayload<{
  select: typeof priceLineFields;
}>;

/** Effective net EUR total of a receipt ITEM line after any allocated Clubcard/receipt discounts. */
export function effectiveLineTotal(line: {
  totalPrice: { toString(): string };
  reviewedTotalPrice?: { toString(): string } | null;
  receivedDiscounts?: { amount: { toString(): string } }[];
}): Decimal {
  const gross = new Decimal((line.reviewedTotalPrice ?? line.totalPrice).toString());
  if (!line.receivedDiscounts?.length) return gross;
  let allocated = new Decimal(0);
  for (const d of line.receivedDiscounts) {
    allocated = allocated.plus(d.amount.toString());
  }
  return gross.minus(allocated);
}

export function normalizedPriceObservation(
  line: Omit<PriceLine, 'receivedDiscounts'> & {
    receivedDiscounts?: { amount: { toString(): string } }[];
  },
  defaultUnit: NormalizedUnit | null,
) {
  const quantity = new Decimal(line.quantity.toString());
  const total = effectiveLineTotal(line);
  if (quantity.lte(0) || total.lte(0)) return null;

  const variant = line.productVariant;
  if (variant && variant.sizeAmount.gt(0) && quantity.isInteger()) {
    return {
      unit: variant.sizeUnit,
      unitPrice: total.div(quantity.times(variant.sizeAmount.toString())),
    };
  }
  const normalized = normalizePrice(line.rawName, quantity, total);
  if (normalized) return normalized;
  if (sizeFromName(line.rawName)) return null; // A package size together with a fractional quantity is ambiguous.
  return { unit: defaultUnit ?? 'PIECE', unitPrice: total.div(quantity) };
}
