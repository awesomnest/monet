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

// The provider supplies names, never database identifiers.
export const classificationSchema = z.strictObject({
  productName,
  categoryName: categoryName.nullish(),
  defaultUnit: unit.nullish(),
  variant: z.strictObject({
    ...variant,
    sizeAmount: variant.sizeAmount.refine((value) => /[1-9]/.test(value)),
  }).nullish(),
  confidence,
});
export type ProductClassification = z.infer<typeof classificationSchema>;

export const suggestionSchema = z.object({
  confidence,
  productId: z.uuid().optional(),
  productName: productName.optional(),
  productVariantId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  categoryName: categoryName.optional(),
  defaultUnit: unit.optional(),
  variant: z.object(variant).optional(),
}).refine((value) => Boolean(value.productId || value.productName));
export type ProductSuggestion = z.infer<typeof suggestionSchema>;
