import { Decimal } from 'decimal.js';

export interface ReceiptDiscountLineInput {
  id: string;
  position: number;
  rawName: string;
  kind: string;
  effectiveTotal: Decimal; // positive for ITEM, negative for DISCOUNT
}

export interface DiscountAllocationTarget {
  id: string;
  availableNet: Decimal; // >= 0
}

export interface ComputedDiscountAllocation {
  targetItemId: string;
  amount: Decimal; // positive, 2 decimal places
}

const DISCOUNT_PREFIX_RE = /\b(clubcard|z[lľ]ava|zlava|akcia|akciov[aá]|cena|kup[oó]n|kupon|voucher|bonus|lidl\s*plus|kaufland\s*card|billa\s*bonus)\b/gi;
const GENERIC_LUMP_RE = /\b(clubcard|z[lľ]ava\s*(z\s*n[aá]kupu|spolu|celkom|celkov[aá])?|kup[oó]n|voucher|lidl\s*plus|kaufland\s*card|billa\s*bonus)\b/i;

function foldText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stripDiscountKeywords(rawName: string): string {
  return foldText(rawName.replace(DISCOUNT_PREFIX_RE, ' '));
}

/**
 * True when a DISCOUNT line sits at the end of a multi-item receipt (no ITEM lines after it)
 * and has no specific product name token (typical Tesco end-of-receipt Clubcard summary line).
 */
export function isTrailingLumpSumDiscount(
  discountLine: ReceiptDiscountLineInput,
  allItems: ReceiptDiscountLineInput[],
): boolean {
  const itemLines = allItems.filter((l) => l.kind === 'ITEM' && l.effectiveTotal.gt(0));
  if (itemLines.length <= 1) return false;
  const hasItemAfter = itemLines.some((l) => l.position > discountLine.position);
  if (hasItemAfter) return false;
  const residual = stripDiscountKeywords(discountLine.rawName);
  return residual.length < 3 || GENERIC_LUMP_RE.test(discountLine.rawName);
}

/**
 * Detects an unambiguous automatic 1-to-1 target ITEM for a DISCOUNT line:
 * 1. If the receipt has only one positive ITEM line with enough net amount, match it.
 * 2. If the discount name (minus generic loyalty/discount words) uniquely matches a single ITEM line, match it.
 * 3. If the discount sits inline (at least one ITEM follows it) right below an ITEM with enough net amount, match that preceding ITEM.
 * Never guesses on trailing lump-sum end-of-receipt discounts (e.g. Tesco Clubcard total at bottom).
 */
export function detectInlineDiscountTarget(
  discountLine: ReceiptDiscountLineInput,
  allItems: ReceiptDiscountLineInput[],
  availableNetByItemId: Map<string, Decimal>,
): string | null {
  if (discountLine.kind !== 'DISCOUNT' || !discountLine.effectiveTotal.lt(0)) return null;
  const discountAbs = discountLine.effectiveTotal.abs();
  const candidates = allItems.filter(
    (l) => l.kind === 'ITEM' && (availableNetByItemId.get(l.id) ?? new Decimal(0)).gte(discountAbs),
  );
  if (!candidates.length) return null;

  // 1. Single-item receipt: unambiguous
  const allPositiveItems = allItems.filter((l) => l.kind === 'ITEM' && l.effectiveTotal.gt(0));
  if (allPositiveItems.length === 1 && candidates.length === 1) {
    return candidates[0]!.id;
  }

  // 2. Named discount uniquely matching one item's normalized name
  const token = stripDiscountKeywords(discountLine.rawName);
  if (token.length >= 3) {
    const namedMatches = candidates.filter((c) => {
      const itemFolded = foldText(c.rawName);
      return itemFolded.includes(token) || token.includes(itemFolded);
    });
    if (namedMatches.length === 1) {
      return namedMatches[0]!.id;
    }
  }

  // 3. Inline discount sitting between items: match immediately preceding ITEM
  const hasItemAfter = allPositiveItems.some((l) => l.position > discountLine.position);
  if (hasItemAfter) {
    const preceding = [...allItems]
      .filter((l) => l.kind === 'ITEM' && l.position < discountLine.position)
      .sort((a, b) => b.position - a.position)[0];
    if (preceding && (availableNetByItemId.get(preceding.id) ?? new Decimal(0)).gte(discountAbs)) {
      return preceding.id;
    }
  }

  return null;
}

/**
 * Distributes `discountAbs` proportionally across `targets` using exact integer-cent
 * largest-remainder rounding, never exceeding any target's `availableNet`.
 * Guarantees SUM(result.amount) === min(discountAbs, SUM(targets.availableNet)).
 */
export function allocateProportionally(
  discountAbs: Decimal,
  targets: DiscountAllocationTarget[],
): ComputedDiscountAllocation[] {
  const totalDiscountCents = discountAbs.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  if (totalDiscountCents <= 0) return [];

  const eligible = targets
    .map((t) => ({
      id: t.id,
      capCents: t.availableNet.mul(100).toDecimalPlaces(0, Decimal.ROUND_FLOOR).toNumber(),
    }))
    .filter((t) => t.capCents > 0);
  if (!eligible.length) return [];

  const totalCapCents = eligible.reduce((sum, t) => sum + t.capCents, 0);
  const toDistribute = Math.min(totalDiscountCents, totalCapCents);

  const allocated = new Map<string, number>(eligible.map((t) => [t.id, 0]));
  let remaining = toDistribute;

  // Iteratively allocate proportionally among uncapped items so no item exceeds its cap.
  while (remaining > 0) {
    const active = eligible.filter((t) => (allocated.get(t.id) ?? 0) < t.capCents);
    if (!active.length) break;
    const activeWeight = active.reduce((sum, t) => sum + (t.capCents - (allocated.get(t.id) ?? 0)), 0);
    if (activeWeight <= 0) break;

    const exactShares = active.map((t, index) => {
      const headroom = t.capCents - (allocated.get(t.id) ?? 0);
      const exact = new Decimal(remaining).mul(headroom).div(activeWeight);
      const floored = Math.min(headroom, exact.floor().toNumber());
      const remainder = floored === headroom ? new Decimal(-1) : exact.minus(floored);
      return { id: t.id, headroom, floored, remainder, index };
    });

    let distributedThisRound = 0;
    for (const share of exactShares) {
      allocated.set(share.id, (allocated.get(share.id) ?? 0) + share.floored);
      distributedThisRound += share.floored;
    }
    remaining -= distributedThisRound;

    if (remaining > 0) {
      const byRemainder = [...exactShares]
        .filter((s) => (allocated.get(s.id) ?? 0) < eligible.find((e) => e.id === s.id)!.capCents)
        .sort((a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index);
      let given = 0;
      for (const s of byRemainder) {
        if (remaining <= 0) break;
        const cap = eligible.find((e) => e.id === s.id)!.capCents;
        const cur = allocated.get(s.id) ?? 0;
        if (cur < cap) {
          allocated.set(s.id, cur + 1);
          remaining--;
          given++;
        }
      }
      if (given === 0 && distributedThisRound === 0) break;
    }
  }

  return eligible
    .map((t) => ({ targetItemId: t.id, cents: allocated.get(t.id) ?? 0 }))
    .filter((entry) => entry.cents > 0)
    .map((entry) => ({
      targetItemId: entry.targetItemId,
      amount: new Decimal(entry.cents).div(100),
    }));
}

export type ValidationResult =
  | { ok: true; allocations: ComputedDiscountAllocation[] }
  | { ok: false; reason: string };

/** Validates user-supplied per-item discount allocations against the discount line and available item net totals. */
export function validateManualAllocations(
  discountAbs: Decimal,
  requested: { targetItemId: string; amount: string }[],
  availableNetByItemId: Map<string, Decimal>,
): ValidationResult {
  const seen = new Set<string>();
  const parsed: ComputedDiscountAllocation[] = [];
  let sum = new Decimal(0);

  for (const entry of requested) {
    const id = entry.targetItemId.toLowerCase();
    if (seen.has(id)) return { ok: false, reason: 'Duplicate target item in discount allocation' };
    seen.add(id);

    const available = availableNetByItemId.get(id);
    if (!available) return { ok: false, reason: 'Target item not found on this receipt' };

    const amount = new Decimal(entry.amount);
    if (!amount.isFinite() || amount.lte(0) || amount.decimalPlaces() > 2) {
      return { ok: false, reason: 'Allocation amount must be a positive EUR amount with at most 2 decimals' };
    }
    if (amount.gt(available)) {
      return { ok: false, reason: 'Allocation exceeds remaining net price of target item' };
    }
    sum = sum.plus(amount);
    parsed.push({ targetItemId: id, amount });
  }

  if (sum.gt(discountAbs)) {
    return { ok: false, reason: 'Total allocated discount exceeds the discount line amount' };
  }

  return { ok: true, allocations: parsed };
}
