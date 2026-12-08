import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { NORMALIZED_UNITS } from '../products/products.dto.js';

const name = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes('\0'));
const productName = name(200);
const categoryName = name(100);
const unit = z.enum(NORMALIZED_UNITS);
const confidence = z.number().min(0).max(1);
const variant = {
  name: name(100),
  sizeAmount: z.string().regex(/^\d{1,9}(?:[.,]\d{1,3})?$/),
  sizeUnit: unit,
};

type UnitRule = { unit: (typeof NORMALIZED_UNITS)[number]; factor: string };

const UNIT_ALIASES: Record<string, UnitRule> = {
  kg: { unit: 'KG', factor: '1' },
  kilogram: { unit: 'KG', factor: '1' },
  kilograms: { unit: 'KG', factor: '1' },
  g: { unit: 'KG', factor: '0.001' },
  gr: { unit: 'KG', factor: '0.001' },
  gram: { unit: 'KG', factor: '0.001' },
  grams: { unit: 'KG', factor: '0.001' },
  gramov: { unit: 'KG', factor: '0.001' },
  l: { unit: 'L', factor: '1' },
  litre: { unit: 'L', factor: '1' },
  liter: { unit: 'L', factor: '1' },
  litres: { unit: 'L', factor: '1' },
  liters: { unit: 'L', factor: '1' },
  dl: { unit: 'L', factor: '0.1' },
  cl: { unit: 'L', factor: '0.01' },
  ml: { unit: 'L', factor: '0.001' },
  millilitre: { unit: 'L', factor: '0.001' },
  milliliter: { unit: 'L', factor: '0.001' },
  millilitres: { unit: 'L', factor: '0.001' },
  milliliters: { unit: 'L', factor: '0.001' },
  piece: { unit: 'PIECE', factor: '1' },
  pieces: { unit: 'PIECE', factor: '1' },
  pc: { unit: 'PIECE', factor: '1' },
  pcs: { unit: 'PIECE', factor: '1' },
  ks: { unit: 'PIECE', factor: '1' },
  kus: { unit: 'PIECE', factor: '1' },
  kusy: { unit: 'PIECE', factor: '1' },
  kusov: { unit: 'PIECE', factor: '1' },
  pack: { unit: 'PIECE', factor: '1' },
  unit: { unit: 'PIECE', factor: '1' },
  units: { unit: 'PIECE', factor: '1' },
  ea: { unit: 'PIECE', factor: '1' },
};

const EXACT_DECIMAL_RE = /^\d{1,9}(?:[.,]\d{1,3})?$/;
const AMOUNT_WITH_UNIT_RE = /^(\d+(?:[.,]\d+)?)(?:\s*([a-zA-Z.]+))?$/;
const MAX_SIZE_AMOUNT = new Decimal('999999999.999');

function lookupUnit(raw: string): UnitRule | null {
  return UNIT_ALIASES[raw.trim().replace(/\.+$/, '').toLowerCase()] ?? null;
}

function normalizeDefaultUnit(value: unknown): unknown {
  if (value == null || typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return lookupUnit(trimmed)?.unit ?? null;
}

const FORBIDDEN_AI_KEYS = new Set(['id', 'productId', 'categoryId', 'productVariantId']);

function hasForbiddenAiKey(record: Record<string, unknown>): boolean {
  for (const key of FORBIDDEN_AI_KEYS) {
    if (Object.hasOwn(record, key)) return true;
  }
  return false;
}

function normalizeVariant(value: unknown): unknown {
  if (value == null) return value;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (hasForbiddenAiKey(record)) return null;
  const rawName = typeof record.name === 'string' ? record.name.trim() : '';
  if (!rawName || rawName.length > 100 || rawName.includes('\0')) return null;

  let rawAmountText: string;
  let inlineUnitText: string | null = null;
  if (typeof record.sizeAmount === 'number') {
    if (!Number.isFinite(record.sizeAmount) || record.sizeAmount <= 0) return null;
    rawAmountText = new Decimal(record.sizeAmount).toFixed();
  } else if (typeof record.sizeAmount === 'string') {
    const match = record.sizeAmount.trim().match(AMOUNT_WITH_UNIT_RE);
    if (!match) return null;
    rawAmountText = match[1]!;
    inlineUnitText = match[2] ?? null;
  } else {
    return null;
  }

  const inlineRule = inlineUnitText ? lookupUnit(inlineUnitText) : null;
  if (inlineUnitText && !inlineRule) return null;

  let fieldRule: UnitRule | null = null;
  if (record.sizeUnit != null) {
    if (typeof record.sizeUnit !== 'string') return null;
    if (record.sizeUnit.trim()) {
      fieldRule = lookupUnit(record.sizeUnit);
      if (!fieldRule) return null;
    }
  }

  if (inlineRule && fieldRule && inlineRule.unit !== fieldRule.unit) return null;
  const rule = inlineRule ?? fieldRule;
  if (!rule) return null;

  // Preserve exact formatted decimals (such as '1.000') when no scaling is needed.
  if (
    rule.factor === '1'
    && typeof record.sizeAmount === 'string'
    && !inlineRule
    && EXACT_DECIMAL_RE.test(rawAmountText)
    && /[1-9]/.test(rawAmountText)
  ) {
    return { name: rawName, sizeAmount: rawAmountText, sizeUnit: rule.unit };
  }

  let scaled: Decimal;
  try {
    scaled = new Decimal(rawAmountText.replace(',', '.')).times(rule.factor);
  } catch {
    return null;
  }
  if (!scaled.isFinite() || scaled.lte(0) || scaled.gt(MAX_SIZE_AMOUNT) || scaled.decimalPlaces() > 3) {
    return null;
  }
  return { name: rawName, sizeAmount: scaled.toFixed(), sizeUnit: rule.unit };
}

function rejectForbiddenAiKeys(value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (hasForbiddenAiKey(value as Record<string, unknown>)) return null;
  }
  return value;
}

// The provider supplies names, never database identifiers.
export const classificationSchema = z.preprocess(
  rejectForbiddenAiKeys,
  z.object({
    productName,
    categoryName: categoryName.nullish(),
    categoryNameSk: categoryName.nullish(),
    categoryNameEn: categoryName.nullish(),
    parentCategoryName: categoryName.nullish(),
    defaultUnit: z.preprocess(normalizeDefaultUnit, unit.nullish()),
    variant: z.preprocess(
      normalizeVariant,
      z.object({
        ...variant,
        sizeAmount: variant.sizeAmount.refine((value) => /[1-9]/.test(value)),
      }).nullish(),
    ),
    confidence,
  }),
);
export type ProductClassification = z.infer<typeof classificationSchema>;

export const suggestionSchema = z.object({
  confidence,
  productId: z.uuid().optional(),
  productName: productName.optional(),
  productVariantId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  categoryName: categoryName.optional(),
  categoryNameSk: categoryName.optional(),
  categoryNameEn: categoryName.optional(),
  parentCategoryName: categoryName.optional(),
  defaultUnit: unit.optional(),
  variant: z.object(variant).optional(),
}).refine((value) => Boolean(value.productId || value.productName));
export type ProductSuggestion = z.infer<typeof suggestionSchema>;
