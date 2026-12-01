import { Decimal } from 'decimal.js';

/**
 * Unit rules for receipt items (plan sections 11 and 13, "What the Real Data Changes").
 * eKasa items have no unit field, so the size is read from the item name.
 */

export type NormalizedUnit = 'KG' | 'L' | 'PIECE';

export interface Size {
  amount: Decimal;
  unit: NormalizedUnit;
}

const FACTORS: Record<string, { unit: NormalizedUnit; factor: string }> = {
  kg: { unit: 'KG', factor: '1' },
  g: { unit: 'KG', factor: '0.001' },
  l: { unit: 'L', factor: '1' },
  dl: { unit: 'L', factor: '0.1' },
  cl: { unit: 'L', factor: '0.01' },
  ml: { unit: 'L', factor: '0.001' },
  ks: { unit: 'PIECE', factor: '1' },
};

// A number directly followed by a unit. Neither side may touch another letter or digit,
// so "A4/10 ks" reads 10 ks and a code such as "P5g" is ignored.
const SIZE_RE = /(?<![\p{L}\d])(\d+(?:[.,]\d+)?)\s*(kg|dl|cl|ml|ks|g|l)(?![\p{L}\d])/giu;

/** The last size in the name, converted to KG, L or PIECE. Null when the name has none. */
export function sizeFromName(name: string): Size | null {
  let found: Size | null = null;
  for (const match of name.matchAll(SIZE_RE)) {
    const amount = new Decimal(match[1].replace(',', '.'));
    const rule = FACTORS[match[2].toLowerCase()];
    if (amount.lte(0) || !rule) continue;
    found = { amount: amount.times(rule.factor), unit: rule.unit };
  }
  return found;
}

export interface NormalizedPrice {
  unit: NormalizedUnit;
  /** Quantity in the normalized unit (for example 12 x 1 l = 12 L). */
  quantity: Decimal;
  /** EUR per normalized unit, rounded to 4 places (`NUMERIC(14,4)`). */
  unitPrice: Decimal;
}

/**
 * Price per kg, litre or piece for a normal item line. Returns null when it cannot be worked out.
 *
 * - A size in the name wins: quantity x size. This covers packages (12 x 1 l).
 * - A fractional quantity with no size is a weighed item sold by the kilogram (inferred from
 *   the sample receipts, so the user can correct it).
 * - A fractional quantity together with a size is ambiguous, so it stays empty.
 * - A whole quantity without any size stays empty. The product default unit is applied
 *   later, when the item is mapped.
 */
export function normalizePrice(
  name: string,
  quantity: Decimal,
  totalPrice: Decimal,
): NormalizedPrice | null {
  if (quantity.lte(0) || totalPrice.lte(0)) return null;

  const size = sizeFromName(name);
  const fractional = !quantity.isInteger();

  let unit: NormalizedUnit;
  let normalizedQuantity: Decimal;
  if (size && !fractional) {
    unit = size.unit;
    normalizedQuantity = quantity.times(size.amount);
  } else if (!size && fractional) {
    unit = 'KG';
    normalizedQuantity = quantity;
  } else {
    return null;
  }

  if (normalizedQuantity.lte(0)) return null;
  return {
    unit,
    quantity: normalizedQuantity,
    unitPrice: totalPrice.div(normalizedQuantity).toDecimalPlaces(4, Decimal.ROUND_HALF_UP),
  };
}
