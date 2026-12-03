import { ApiProperty, ApiPropertyOptional, type SchemaObject } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';
import { Currency, NormalizedUnit } from '../generated/prisma/enums.js';
import { FOOD_MAX_PAGE_SIZE } from './food-feed.service.js';

export class FoodPageQuery {
  @ApiPropertyOptional({ type: String, description: 'Opaque cursor from the previous page' })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsString()
  @Length(1, 512)
  cursor?: string;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: FOOD_MAX_PAGE_SIZE })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(FOOD_MAX_PAGE_SIZE)
  pageSize?: number;
}

export class FoodPricesQuery extends FoodPageQuery {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  productId!: string;
}

const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const text: SchemaObject = { type: 'string' };
const date: SchemaObject = { type: 'string', format: 'date' };
const timestamp: SchemaObject = { type: 'string', format: 'date-time' };
const decimal: SchemaObject = { type: 'string', pattern: '^-?\\d+(\\.\\d+)?$' };
const unit: SchemaObject = { type: 'string', enum: Object.values(NormalizedUnit) };
const int: SchemaObject = { type: 'integer', minimum: 1 };

function nullable(schema: SchemaObject): SchemaObject {
  return { ...schema, nullable: true };
}

function object(properties: Record<string, SchemaObject>): SchemaObject {
  return { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) };
}

function array(items: SchemaObject): SchemaObject {
  return { type: 'array', items };
}

function feedPage(
  id: 'productId' | 'lineId' | 'offerId',
  fields: Record<string, SchemaObject>,
): SchemaObject {
  const identity = {
    [id]: uuid,
    updatedAt: timestamp,
    ...(id === 'lineId' ? { lineVersion: int } : {}),
  };
  return object({
    items: array({
      oneOf: [
        object({ ...identity, deleted: { type: 'boolean', enum: [false] }, ...fields }),
        object({ ...identity, deleted: { type: 'boolean', enum: [true] } }),
      ],
    }),
    snapshotWatermark: text,
    nextCursor: text,
    hasMore: { type: 'boolean' },
  });
}

export const capabilitiesSchema = object({
  contractVersion: { type: 'integer', enum: [1] },
  enabledCapabilities: array({ type: 'string', enum: ['catalogue', 'purchases', 'prices', 'offers'] }),
  pageLimits: object({ default: int, max: int }),
});

export const cataloguePageSchema = feedPage('productId', {
  name: text,
  brand: nullable(text),
  category: object({ nameEn: text, nameSk: text }),
  unit: nullable(unit),
  variants: array(object({ variantId: uuid, name: text, packageSize: decimal, packageUnit: unit })),
  mappings: array(object({ mappingId: uuid, variantId: nullable(uuid) })),
});

export const purchasesPageSchema = feedPage('lineId', {
  receiptId: uuid,
  productId: uuid,
  variantId: nullable(uuid),
  classification: { type: 'string', enum: ['food'] },
  quantity: decimal,
  unit: nullable(unit),
  merchantId: nullable(uuid),
  merchantLabel: nullable(text),
  purchaseDate: date,
});

export const offersPageSchema = feedPage('offerId', {
  productId: uuid,
  variantId: nullable(uuid),
  merchantId: uuid,
  merchantLabel: nullable(text),
  currency: { type: 'string', enum: ['EUR'] },
  unit: nullable(unit),
  packageSize: nullable(decimal),
  packageUnit: nullable(unit),
  promotionPrice: decimal,
  validFrom: date,
  validTo: date,
  loyaltyTerms: nullable(text),
});

export const pricesPageSchema = object({
  items: array(object({
    productId: uuid,
    comparableUnitPrice: nullable(decimal),
    currency: { type: 'string', enum: Object.values(Currency) },
    unit: nullable(unit),
    packageSize: nullable(decimal),
    purchaseDate: date,
    coverageCount: int,
    coverageFrom: date,
    coverageTo: date,
    comparability: { type: 'string', enum: ['comparable', 'unknown', 'incomparable'] },
  })),
  snapshotWatermark: text,
  nextCursor: nullable(text),
});
