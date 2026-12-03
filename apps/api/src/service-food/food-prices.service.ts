import { createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AppConfig } from '../config/app-config.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { Currency, NormalizedUnit } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { normalizedPriceObservation, priceLineFields } from '../receipts/price-observation.js';
import { sizeFromName } from '../receipts/units.js';
import { FOOD_DEFAULT_PAGE_SIZE, FOOD_MAX_PAGE_SIZE } from './food-feed.service.js';

export interface FoodPrice {
  productId: string;
  comparableUnitPrice: string | null;
  currency: Currency;
  unit: NormalizedUnit | null;
  packageSize: string | null;
  purchaseDate: string;
  coverageCount: number;
  coverageFrom: string;
  coverageTo: string;
  comparability: 'comparable' | 'unknown' | 'incomparable';
}

export interface FoodPricesPage {
  items: FoodPrice[];
  snapshotWatermark: string;
  nextCursor: string | null;
}

interface PriceCursor {
  productId: string;
  watermark: string;
  offset: number;
}

interface PriceSnapshot {
  fingerprint: string;
  count: number;
  first: Date | null;
  last: Date | null;
  lineIds: string[];
}

const observationFields = {
  ...priceLineFields,
  id: true,
  productVariant: { select: { ...priceLineFields.productVariant.select, productId: true } },
  product: { select: { defaultUnit: true } },
  receipt: { select: { currency: true, occurredOn: true } },
} as const;

type Observation = Prisma.ReceiptItemGetPayload<{ select: typeof observationFields }>;

@Injectable()
export class FoodPricesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
  ) {}

  async page(requestedProductId: string, cursor?: string, pageSize = FOOD_DEFAULT_PAGE_SIZE): Promise<FoodPricesPage> {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > FOOD_MAX_PAGE_SIZE) {
      throw new BadRequestException();
    }
    const productId = requestedProductId.toLowerCase();
    const position = cursor === undefined ? null : this.readCursor(cursor, productId);
    const offset = position?.offset ?? 0;

    return this.prisma.$transaction(async (tx) => {
      // A price cursor continues the same view of the inputs or explicitly restarts. The
      // fingerprint includes edits and removals, including variant sizes and discount allocations.
      const [snapshot] = await tx.$queryRaw<PriceSnapshot[]>`
        WITH eligible AS MATERIALIZED (
          SELECT line.id, receipt.occurred_on AS purchase_date,
            encode(sha256(convert_to(jsonb_build_array(
              receipt.occurred_on, receipt.currency, line.raw_name, line.quantity,
              COALESCE(line.reviewed_total_price, line.total_price), product.default_unit,
              variant.size_amount, variant.size_unit,
              (SELECT COALESCE(sum(discount.amount), 0)
               FROM receipt_item_discount_allocations discount WHERE discount.target_item_id = line.id)
            )::text, 'UTF8')), 'hex') AS row_fingerprint
          FROM receipt_items line
          JOIN service_food_purchases purchase ON purchase.id = line.id
          JOIN receipts receipt ON receipt.id = line.receipt_id
          JOIN products product ON product.id = line.product_id
          LEFT JOIN product_variants variant ON variant.id = line.product_variant_id AND variant.product_id = product.id
          WHERE line.product_id = ${productId}::uuid
        )
        SELECT encode(sha256(convert_to(COALESCE(string_agg(id::text || row_fingerprint, '' ORDER BY id), ''),
          'UTF8')), 'hex') AS fingerprint,
          count(*)::int AS count, min(purchase_date) AS first, max(purchase_date) AS last,
          ARRAY(SELECT id FROM eligible ORDER BY purchase_date DESC, id DESC
                OFFSET ${offset} LIMIT ${pageSize + 1}) AS "lineIds"
        FROM eligible
      `;
      const snapshotWatermark = this.sign('watermark', `${productId}:${snapshot.fingerprint}`).toString('hex');
      if (position && position.watermark !== snapshotWatermark) {
        throw new ConflictException({ error: 'FOOD_PRICE_SNAPSHOT_CHANGED', message: 'Restart prices without a cursor' });
      }
      if (!snapshot.first || !snapshot.last || snapshot.lineIds.length === 0) {
        return { items: [], snapshotWatermark, nextCursor: null };
      }

      const ids = snapshot.lineIds.slice(0, pageSize);
      const observations = await tx.receiptItem.findMany({ where: { id: { in: ids } }, select: observationFields });
      const byId = new Map(observations.map((observation) => [observation.id, observation]));
      const coverage = {
        coverageCount: snapshot.count,
        coverageFrom: snapshot.first.toISOString().slice(0, 10),
        coverageTo: snapshot.last.toISOString().slice(0, 10),
      };
      const items = ids.map((id) => toFoodPrice(productId, byId.get(id)!, coverage));
      const nextCursor = snapshot.lineIds.length > pageSize
        ? this.writeCursor({ productId, watermark: snapshotWatermark, offset: offset + pageSize })
        : null;
      return { items, snapshotWatermark, nextCursor };
    }, { isolationLevel: 'RepeatableRead' });
  }

  private readCursor(cursor: string, productId: string): PriceCursor {
    const invalid = () => new BadRequestException({ error: 'INVALID_FOOD_PRICE_CURSOR', message: 'Invalid price cursor' });
    if (cursor.length > 256 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cursor)) throw invalid();
    const [payload, signature] = cursor.split('.');
    const actual = Buffer.from(signature, 'base64url');
    const expected = this.sign('cursor', payload);
    const body = Buffer.from(payload, 'base64url');
    if (body.toString('base64url') !== payload || actual.toString('base64url') !== signature || !timingSafeEqual(actual, expected)) {
      throw invalid();
    }
    try {
      const value = JSON.parse(body.toString('utf8')) as Record<string, unknown> | null;
      if (value?.productId === productId && typeof value.watermark === 'string' && /^[a-f0-9]{64}$/.test(value.watermark)
        && typeof value.offset === 'number' && Number.isSafeInteger(value.offset) && value.offset > 0) {
        return { productId, watermark: value.watermark, offset: value.offset };
      }
    } catch {
      throw invalid();
    }
    throw invalid();
  }

  private writeCursor(value: PriceCursor): string {
    const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${payload}.${this.sign('cursor', payload).toString('base64url')}`;
  }

  private sign(domain: 'cursor' | 'watermark', value: string): Buffer {
    return createHmac('sha256', this.config.get('JWT_SECRET')).update(`monet.food.prices.v1.${domain}:${value}`).digest();
  }
}

function toFoodPrice(
  productId: string,
  line: Observation,
  coverage: Pick<FoodPrice, 'coverageFrom' | 'coverageTo' | 'coverageCount'>,
): FoodPrice {
  const quantity = new Decimal(line.quantity.toString());
  const variant = line.productVariant?.productId === productId ? line.productVariant : null;
  const namedSize = sizeFromName(line.rawName);
  const hasVariantBasis = !!variant && variant.sizeAmount.gt(0) && quantity.isInteger();
  const hasKnownUnit = hasVariantBasis || !!namedSize || !quantity.isInteger() || !!line.product!.defaultUnit;
  const normalized = hasKnownUnit
    ? normalizedPriceObservation({ ...line, productVariant: variant }, line.product!.defaultUnit)
    : null;
  const size = hasVariantBasis
    ? { amount: new Decimal(variant.sizeAmount.toString()), unit: variant.sizeUnit }
    : namedSize;
  const packageSize = quantity.isInteger() && size && normalized?.unit === size.unit ? size.amount : null;
  return {
    productId,
    comparableUnitPrice: normalized?.unitPrice.toFixed(4) ?? null,
    currency: line.receipt.currency,
    unit: normalized?.unit ?? null,
    packageSize: packageSize?.toFixed(Math.max(3, packageSize.decimalPlaces())) ?? null,
    purchaseDate: line.receipt.occurredOn!.toISOString().slice(0, 10),
    ...coverage,
    comparability: normalized ? 'comparable' : hasKnownUnit ? 'incomparable' : 'unknown',
  };
}
