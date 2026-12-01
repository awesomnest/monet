import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Decimal } from 'decimal.js';
import {
  AI_SETTINGS_KEY,
  aiConnection,
  aiCredential,
  readAiSettings,
} from '../ai/ai-settings.js';
import { AuditService } from '../audit/audit.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { AppConfig } from '../config/app-config.js';
import type { NormalizedUnit, Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { normalizeName } from '../products/item-mappings.service.js';
import { normalizePrice } from '../receipts/units.js';
import { bratislavaToday } from '../reporting/reporting.dto.js';
import { toMoneyString } from '../transactions/money.js';
import { extractLeafletOffersWithVisionAi } from './leaflet-ai-extractor.js';
import { JsonFeedLeafletAdapter, type LeafletSourceAdapter } from './leaflet-feed.adapter.js';
import type {
  BatchCreateOffersDto,
  CreatePromotionalOfferDto,
  ListOffersQueryDto,
  SyncLeafletFeedDto,
  UpdatePromotionalOfferDto,
} from './leaflets.dto.js';

const offerInclude = {
  merchant: { select: { id: true, name: true } },
  product: { select: { id: true, name: true, defaultUnit: true, categoryId: true } },
  productVariant: { select: { id: true, name: true, sizeAmount: true, sizeUnit: true } },
} satisfies Prisma.PromotionalOfferInclude;

type PopulatedOffer = Prisma.PromotionalOfferGetPayload<{ include: typeof offerInclude }>;

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_LEAFLET_IMAGE_BYTES = 10 * 1024 * 1024;

function parsePositiveDecimal(raw: string, errorCode: string): Decimal {
  const d = new Decimal(raw.replace(',', '.'));
  if (!d.isFinite() || d.lte(0)) {
    throw new BadRequestException({ error: errorCode, message: 'Value must be greater than zero' });
  }
  return d;
}

function computeNormalizedOfferUnitPrice(input: {
  rawTitle: string;
  promoPrice: Decimal;
  quantity: Decimal;
  unit: NormalizedUnit | null;
  sizeAmount: Decimal | null;
  sizeUnit: NormalizedUnit | null;
  defaultUnit: NormalizedUnit | null;
}): { normalizedUnit: NormalizedUnit | null; normalizedUnitPrice: string | null } {
  if (input.sizeAmount && input.sizeUnit && input.sizeAmount.gt(0)) {
    const totalUnits = input.quantity.mul(input.sizeAmount);
    if (totalUnits.gt(0)) {
      return {
        normalizedUnit: input.sizeUnit,
        normalizedUnitPrice: input.promoPrice.div(totalUnits).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4),
      };
    }
  }
  const fromUnits = normalizePrice(input.rawTitle, input.quantity, input.promoPrice);
  if (fromUnits) {
    return {
      normalizedUnit: fromUnits.unit,
      normalizedUnitPrice: fromUnits.unitPrice.toFixed(4),
    };
  }
  const fallbackUnit = input.unit ?? input.defaultUnit;
  if (fallbackUnit && input.quantity.gt(0)) {
    return {
      normalizedUnit: fallbackUnit,
      normalizedUnitPrice: input.promoPrice.div(input.quantity).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4),
    };
  }
  return { normalizedUnit: null, normalizedUnitPrice: null };
}

function serializeOffer(
  offer: PopulatedOffer,
  extras?: { matchingListNames?: string[]; hitsMinPriceAlert?: boolean },
) {
  return {
    id: offer.id,
    merchantId: offer.merchantId,
    merchantName: offer.merchant.name,
    productId: offer.productId,
    productName: offer.product?.name ?? null,
    productVariantId: offer.productVariantId,
    variantName: offer.productVariant?.name ?? null,
    rawTitle: offer.rawTitle,
    promoPrice: toMoneyString(offer.promoPrice),
    regularPrice: offer.regularPrice ? toMoneyString(offer.regularPrice) : null,
    quantity: new Decimal(offer.quantity.toString()).toString(),
    unit: offer.unit,
    sizeAmount: offer.sizeAmount ? new Decimal(offer.sizeAmount.toString()).toString() : null,
    sizeUnit: offer.sizeUnit,
    normalizedUnit: offer.normalizedUnit,
    normalizedUnitPrice: offer.normalizedUnitPrice ? offer.normalizedUnitPrice.toFixed(4) : null,
    loyaltyProgram: offer.loyaltyProgram,
    validFrom: offer.validFrom.toISOString().slice(0, 10),
    validTo: offer.validTo.toISOString().slice(0, 10),
    source: offer.source,
    externalKey: offer.externalKey,
    matchingListNames: extras?.matchingListNames ?? [],
    hitsMinPriceAlert: extras?.hitsMinPriceAlert ?? false,
    createdAt: offer.createdAt.toISOString(),
    updatedAt: offer.updatedAt.toISOString(),
  };
}

@Injectable()
export class LeafletsService {
  /** Overridable in integration tests so external calls never hit the internet. */
  fetchFn: typeof fetch = fetch;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async listMerchants() {
    return this.prisma.merchant.findMany({
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async listOffers(query: ListOffersQueryDto) {
    const asOfIso = query.asOf ?? bratislavaToday();
    const asOfDate = parseCalendarDate(asOfIso);
    if (!asOfDate) throw new BadRequestException({ error: 'INVALID_DATE', message: 'Invalid asOf date' });

    const activeOnly = query.activeOnly !== 'false';
    const matchingListsOnly = query.matchingLists === 'true';

    const [offers, activeListItems, minPriceRules] = await Promise.all([
      this.prisma.promotionalOffer.findMany({
        where: {
          ...(activeOnly ? { validFrom: { lte: asOfDate }, validTo: { gte: asOfDate } } : {}),
          ...(query.merchantId ? { merchantId: query.merchantId } : {}),
          ...(query.productId ? { productId: query.productId } : {}),
        },
        include: offerInclude,
        orderBy: [{ validTo: 'asc' }, { promoPrice: 'asc' }],
        take: 300,
      }),
      this.prisma.shoppingListItem.findMany({
        where: {
          productId: { not: null },
          status: { in: ['PENDING', 'CHECKED'] },
          list: { status: 'ACTIVE' },
        },
        select: { productId: true, list: { select: { name: true } } },
      }),
      this.prisma.priceAlertRule.findMany({
        where: {
          kind: 'MIN_PRICE',
          isActive: true,
          deletedAt: null,
          productId: { not: null },
          targetUnitPrice: { not: null },
        },
        select: { productId: true, unit: true, targetUnitPrice: true },
      }),
    ]);

    const listsByProduct = new Map<string, Set<string>>();
    for (const item of activeListItems) {
      if (!item.productId) continue;
      const set = listsByProduct.get(item.productId) ?? new Set<string>();
      set.add(item.list.name);
      listsByProduct.set(item.productId, set);
    }

    const rulesByProduct = new Map<string, { unit: NormalizedUnit | null; target: Decimal }[]>();
    for (const r of minPriceRules) {
      if (!r.productId || !r.targetUnitPrice) continue;
      const arr = rulesByProduct.get(r.productId) ?? [];
      arr.push({ unit: r.unit, target: new Decimal(r.targetUnitPrice.toString()) });
      rulesByProduct.set(r.productId, arr);
    }

    const serialized = offers.map((offer) => {
      const matchingListNames = offer.productId ? [...(listsByProduct.get(offer.productId) ?? [])] : [];
      let hitsMinPriceAlert = false;
      if (offer.productId && offer.normalizedUnitPrice) {
        const offerUnitPrice = new Decimal(offer.normalizedUnitPrice.toString());
        const rules = rulesByProduct.get(offer.productId) ?? [];
        hitsMinPriceAlert = rules.some(
          (r) =>
            (r.unit === null || offer.normalizedUnit === null || r.unit === offer.normalizedUnit) &&
            offerUnitPrice.lte(r.target),
        );
      }
      return serializeOffer(offer, { matchingListNames, hitsMinPriceAlert });
    });

    const filtered = matchingListsOnly
      ? serialized.filter((o) => o.matchingListNames.length > 0)
      : serialized;

    return {
      asOf: asOfIso,
      feedConfigured: Boolean(this.config.get('LEAFLET_FEED_URL')),
      items: filtered,
    };
  }

  private async resolveMerchant(
    tx: Prisma.TransactionClient,
    merchantId: string | null | undefined,
    merchantName: string | undefined,
    merchantIco?: string | null,
  ): Promise<string> {
    if (merchantId) {
      const found = await tx.merchant.findUnique({ where: { id: merchantId } });
      if (!found) throw new NotFoundException('MERCHANT_NOT_FOUND');
      return found.id;
    }
    const trimmed = merchantName?.trim();
    if (!trimmed) {
      throw new BadRequestException({ error: 'MERCHANT_REQUIRED', message: 'Choose a shop or enter a shop name' });
    }
    if (merchantIco?.trim()) {
      const byIco = await tx.merchant.findUnique({ where: { ico: merchantIco.trim() } });
      if (byIco) return byIco.id;
    }
    const existing = await tx.merchant.findFirst({
      where: { name: { equals: trimmed, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) return existing.id;
    const created = await tx.merchant.create({
      data: { name: trimmed, ...(merchantIco?.trim() ? { ico: merchantIco.trim() } : {}) },
      select: { id: true },
    });
    return created.id;
  }

  private async autoMatchProduct(
    tx: Prisma.TransactionClient,
    merchantId: string,
    rawTitle: string,
  ): Promise<{ productId: string | null; productVariantId: string | null; defaultUnit: NormalizedUnit | null }> {
    const normalized = normalizeName(rawTitle);
    const mapping = await tx.itemMapping.findFirst({
      where: {
        normalizedName: normalized,
        OR: [{ merchantId }, { merchantId: null }],
        product: { isActive: true },
      },
      orderBy: [{ merchantId: 'asc' }],
      include: { product: { select: { defaultUnit: true } } },
    });
    if (mapping) {
      return {
        productId: mapping.productId,
        productVariantId: mapping.productVariantId,
        defaultUnit: mapping.product.defaultUnit,
      };
    }
    const products = await tx.product.findMany({
      where: { isActive: true },
      select: { id: true, name: true, defaultUnit: true },
    });
    const exact = products.find((p) => normalizeName(p.name) === normalized);
    if (exact) {
      return { productId: exact.id, productVariantId: null, defaultUnit: exact.defaultUnit };
    }
    return { productId: null, productVariantId: null, defaultUnit: null };
  }

  private async prepareOfferData(
    tx: Prisma.TransactionClient,
    dto: CreatePromotionalOfferDto,
    actorId: string | null,
  ) {
    const validFrom = parseCalendarDate(dto.validFrom);
    const validTo = parseCalendarDate(dto.validTo);
    if (!validFrom || !validTo || validTo < validFrom) {
      throw new BadRequestException({ error: 'OFFER_INVALID_DATES', message: 'validTo must be on or after validFrom' });
    }
    const promoPrice = parsePositiveDecimal(dto.promoPrice, 'INVALID_PROMO_PRICE');
    const regularPrice = dto.regularPrice ? parsePositiveDecimal(dto.regularPrice, 'INVALID_REGULAR_PRICE') : null;
    const quantity = dto.quantity ? parsePositiveDecimal(dto.quantity, 'INVALID_QUANTITY') : new Decimal(1);
    const sizeAmount = dto.sizeAmount ? parsePositiveDecimal(dto.sizeAmount, 'INVALID_SIZE') : null;

    const merchantId = await this.resolveMerchant(tx, dto.merchantId, dto.merchantName);

    let productId = dto.productId ?? null;
    let productVariantId = dto.productVariantId ?? null;
    let defaultUnit: NormalizedUnit | null = null;

    if (productId) {
      const product = await tx.product.findFirst({ where: { id: productId, isActive: true } });
      if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');
      defaultUnit = product.defaultUnit;
    } else {
      const auto = await this.autoMatchProduct(tx, merchantId, dto.rawTitle);
      productId = auto.productId;
      productVariantId = auto.productVariantId;
      defaultUnit = auto.defaultUnit;
    }

    const { normalizedUnit, normalizedUnitPrice } = computeNormalizedOfferUnitPrice({
      rawTitle: dto.rawTitle,
      promoPrice,
      quantity,
      unit: dto.unit ?? null,
      sizeAmount,
      sizeUnit: dto.sizeUnit ?? null,
      defaultUnit,
    });

    return {
      merchantId,
      productId,
      productVariantId,
      rawTitle: dto.rawTitle.trim(),
      promoPrice: promoPrice.toFixed(2),
      regularPrice: regularPrice ? regularPrice.toFixed(2) : null,
      quantity: quantity.toFixed(3),
      unit: dto.unit ?? null,
      sizeAmount: sizeAmount ? sizeAmount.toFixed(3) : null,
      sizeUnit: dto.sizeUnit ?? null,
      normalizedUnit,
      normalizedUnitPrice,
      loyaltyProgram: dto.loyaltyProgram?.trim() || null,
      validFrom,
      validTo,
      source: dto.source ?? 'MANUAL',
      externalKey: dto.externalKey?.trim() || null,
      createdById: actorId,
    };
  }

  async createOffer(dto: CreatePromotionalOfferDto, actorId: string) {
    const view = await this.prisma.$transaction(async (tx) => {
      const data = await this.prepareOfferData(tx, dto, actorId);
      const created = await tx.promotionalOffer.create({ data, include: offerInclude });
      const serialized = serializeOffer(created);
      await this.audit.record(
        {
          actorId,
          entityType: 'promotional_offer',
          entityId: created.id,
          action: 'promotional_offer.create',
          after: { merchantId: serialized.merchantId, rawTitle: serialized.rawTitle, promoPrice: serialized.promoPrice, source: serialized.source },
        },
        tx,
      );
      return serialized;
    });
    void this.notifyMatchingBargains([view.id]);
    return view;
  }

  async batchCreateOffers(dto: BatchCreateOffersDto, actorId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const createdViews = [];
      for (const item of dto.offers) {
        const data = await this.prepareOfferData(tx, item, actorId);
        const created = await tx.promotionalOffer.create({ data, include: offerInclude });
        createdViews.push(serializeOffer(created));
      }
      await this.audit.record(
        {
          actorId,
          entityType: 'promotional_offer',
          entityId: createdViews[0]!.id,
          action: 'promotional_offer.batch_create',
          after: { count: createdViews.length },
        },
        tx,
      );
      return { id: createdViews[0]!.id, createdCount: createdViews.length, items: createdViews };
    });
    void this.notifyMatchingBargains(result.items.map((item) => item.id));
    return result;
  }

  private async notifyMatchingBargains(offerIds: string[]): Promise<void> {
    if (!this.notifications || !offerIds.length) return;
    try {
      const offers = await this.prisma.promotionalOffer.findMany({
        where: { id: { in: offerIds }, productId: { not: null } },
        include: offerInclude,
      });
      if (!offers.length) return;

      const productIds = [...new Set(offers.map((o) => o.productId!).filter(Boolean))];
      const [shoppingItems, minRules] = await Promise.all([
        this.prisma.shoppingListItem.findMany({
          where: {
            productId: { in: productIds },
            status: 'PENDING',
            list: { status: 'ACTIVE' },
          },
          select: { productId: true },
        }),
        this.prisma.priceAlertRule.findMany({
          where: {
            deletedAt: null,
            isActive: true,
            kind: 'MIN_PRICE',
            productId: { in: productIds },
          },
          select: { productId: true, unit: true, targetUnitPrice: true },
        }),
      ]);

      const shoppingProducts = new Set(shoppingItems.map((i) => i.productId!));

      for (const offer of offers) {
        const productId = offer.productId;
        if (!productId) continue;
        const onList = shoppingProducts.has(productId);
        const hitsRule =
          offer.normalizedUnitPrice !== null &&
          offer.normalizedUnit !== null &&
          minRules.some(
            (rule) =>
              rule.productId === productId &&
              rule.unit === offer.normalizedUnit &&
              rule.targetUnitPrice !== null &&
              new Decimal(offer.normalizedUnitPrice!.toString()).lte(new Decimal(rule.targetUnitPrice.toString())),
          );
        if (!onList && !hitsRule) continue;

        await this.notifications.notify({
          kind: 'LEAFLET_DEAL',
          url: '/shopping',
          dedupeKey: `leaflet:${offer.id}`,
          params: {
            productName: offer.product?.name ?? offer.rawTitle,
            merchantName: offer.merchant.name,
          },
        });
      }
    } catch {
      // Leaflet notifications never block offer creation/sync.
    }
  }

  async updateOffer(id: string, dto: UpdatePromotionalOfferDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.promotionalOffer.findUnique({ where: { id }, include: offerInclude });
      if (!before) throw new NotFoundException();

      const validFrom = dto.validFrom ? parseCalendarDate(dto.validFrom) : before.validFrom;
      const validTo = dto.validTo ? parseCalendarDate(dto.validTo) : before.validTo;
      if (!validFrom || !validTo || validTo < validFrom) {
        throw new BadRequestException({ error: 'OFFER_INVALID_DATES', message: 'validTo must be on or after validFrom' });
      }
      const promoPrice = dto.promoPrice
        ? parsePositiveDecimal(dto.promoPrice, 'INVALID_PROMO_PRICE')
        : new Decimal(before.promoPrice.toString());
      const regularPrice =
        dto.regularPrice !== undefined
          ? dto.regularPrice
            ? parsePositiveDecimal(dto.regularPrice, 'INVALID_REGULAR_PRICE')
            : null
          : before.regularPrice
            ? new Decimal(before.regularPrice.toString())
            : null;
      const quantity = dto.quantity
        ? parsePositiveDecimal(dto.quantity, 'INVALID_QUANTITY')
        : new Decimal(before.quantity.toString());
      const sizeAmount =
        dto.sizeAmount !== undefined
          ? dto.sizeAmount
            ? parsePositiveDecimal(dto.sizeAmount, 'INVALID_SIZE')
            : null
          : before.sizeAmount
            ? new Decimal(before.sizeAmount.toString())
            : null;
      const sizeUnit = dto.sizeUnit !== undefined ? dto.sizeUnit : before.sizeUnit;
      const unit = dto.unit !== undefined ? dto.unit : before.unit;
      const rawTitle = dto.rawTitle !== undefined ? dto.rawTitle.trim() : before.rawTitle;
      const productId = dto.productId !== undefined ? dto.productId : before.productId;
      let defaultUnit: NormalizedUnit | null = before.product?.defaultUnit ?? null;
      if (dto.productId !== undefined) {
        if (dto.productId) {
          const prod = await tx.product.findFirst({ where: { id: dto.productId, isActive: true } });
          if (!prod) throw new NotFoundException('PRODUCT_NOT_FOUND');
          defaultUnit = prod.defaultUnit;
        } else {
          defaultUnit = null;
        }
      }

      const { normalizedUnit, normalizedUnitPrice } = computeNormalizedOfferUnitPrice({
        rawTitle,
        promoPrice,
        quantity,
        unit,
        sizeAmount,
        sizeUnit,
        defaultUnit,
      });

      const updated = await tx.promotionalOffer.update({
        where: { id },
        data: {
          productId,
          ...(dto.productVariantId !== undefined ? { productVariantId: dto.productVariantId } : {}),
          rawTitle,
          promoPrice: promoPrice.toFixed(2),
          regularPrice: regularPrice ? regularPrice.toFixed(2) : null,
          quantity: quantity.toFixed(3),
          unit,
          sizeAmount: sizeAmount ? sizeAmount.toFixed(3) : null,
          sizeUnit,
          normalizedUnit,
          normalizedUnitPrice,
          ...(dto.loyaltyProgram !== undefined ? { loyaltyProgram: dto.loyaltyProgram?.trim() || null } : {}),
          validFrom,
          validTo,
        },
        include: offerInclude,
      });
      const view = serializeOffer(updated);
      await this.audit.record(
        {
          actorId,
          entityType: 'promotional_offer',
          entityId: id,
          action: 'promotional_offer.update',
          before: { rawTitle: before.rawTitle, promoPrice: toMoneyString(before.promoPrice) },
          after: { rawTitle: view.rawTitle, promoPrice: view.promoPrice },
        },
        tx,
      );
      return view;
    });
  }

  async deleteOffer(id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.promotionalOffer.findUnique({ where: { id } });
      if (!before) throw new NotFoundException();
      await tx.promotionalOffer.delete({ where: { id } });
      await this.audit.record(
        {
          actorId,
          entityType: 'promotional_offer',
          entityId: id,
          action: 'promotional_offer.delete',
          before: { merchantId: before.merchantId, rawTitle: before.rawTitle, promoPrice: toMoneyString(before.promoPrice) },
        },
        tx,
      );
    });
  }

  async extractPreviewFromImage(file: { buffer?: Buffer; mimetype?: string; size?: number }) {
    if (!file?.buffer?.length) {
      throw new BadRequestException({ error: 'LEAFLET_IMAGE_REQUIRED', message: 'Upload a leaflet image' });
    }
    if (!file.mimetype || !ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
      throw new UnsupportedMediaTypeException({
        error: 'UNSUPPORTED_IMAGE_TYPE',
        message: 'Upload a JPEG, PNG, or WebP leaflet image',
      });
    }
    if (file.buffer.byteLength > MAX_LEAFLET_IMAGE_BYTES) {
      throw new BadRequestException({ error: 'PAYLOAD_TOO_LARGE', message: 'Image must be 10 MB or smaller' });
    }

    const settingRow = await this.prisma.setting.findUnique({ where: { key: AI_SETTINGS_KEY } });
    const aiSettings = readAiSettings(settingRow);
    const credential = aiCredential(aiSettings, this.config);
    const connection = aiConnection(aiSettings, credential);
    if (!connection) {
      throw new BadRequestException({
        error: 'AI_NOT_CONFIGURED',
        message: 'Enable and configure an AI provider in Settings to extract leaflet photos',
      });
    }

    const preview = await extractLeafletOffersWithVisionAi(
      connection,
      file.buffer.toString('base64'),
      file.mimetype,
      this.fetchFn,
    );

    const matchedMerchant = preview.merchantName
      ? await this.prisma.merchant.findFirst({
          where: { name: { equals: preview.merchantName, mode: 'insensitive' } },
          select: { id: true, name: true },
        })
      : null;

    const enriched = await Promise.all(
      preview.offers.map(async (offer) => {
        const auto = matchedMerchant
          ? await this.autoMatchProduct(this.prisma, matchedMerchant.id, offer.rawTitle)
          : { productId: null, productVariantId: null, defaultUnit: null };
        const product = auto.productId
          ? await this.prisma.product.findUnique({ where: { id: auto.productId }, select: { id: true, name: true } })
          : null;
        return {
          ...offer,
          matchedProductId: product?.id ?? null,
          matchedProductName: product?.name ?? null,
        };
      }),
    );

    return {
      merchantId: matchedMerchant?.id ?? null,
      merchantName: matchedMerchant?.name ?? preview.merchantName ?? null,
      validFrom: preview.validFrom ?? bratislavaToday(),
      validTo: preview.validTo ?? bratislavaToday(),
      offers: enriched,
    };
  }

  async syncFromAdapter(adapter: LeafletSourceAdapter, actorId: string) {
    const incoming = await adapter.fetchOffers();
    let created = 0;
    let updated = 0;

    const result = await this.prisma.$transaction(async (tx) => {
      const createdIds: string[] = [];
      for (const offer of incoming) {
        const merchantId = await this.resolveMerchant(tx, null, offer.merchantName, offer.merchantIco);
        const auto = await this.autoMatchProduct(tx, merchantId, offer.rawTitle);
        const promoPrice = new Decimal(offer.promoPrice);
        const regularPrice = offer.regularPrice ? new Decimal(offer.regularPrice) : null;
        const quantity = new Decimal(offer.quantity);
        const sizeAmount = offer.sizeAmount ? new Decimal(offer.sizeAmount) : null;
        const validFrom = parseCalendarDate(offer.validFrom)!;
        const validTo = parseCalendarDate(offer.validTo)!;
        const { normalizedUnit, normalizedUnitPrice } = computeNormalizedOfferUnitPrice({
          rawTitle: offer.rawTitle,
          promoPrice,
          quantity,
          unit: offer.unit ?? null,
          sizeAmount,
          sizeUnit: offer.sizeUnit ?? null,
          defaultUnit: auto.defaultUnit,
        });

        const existing = await tx.promotionalOffer.findUnique({
          where: { merchantId_externalKey: { merchantId, externalKey: offer.externalKey } },
          select: { id: true, productId: true, productVariantId: true },
        });

        if (existing) {
          await tx.promotionalOffer.update({
            where: { id: existing.id },
            data: {
              rawTitle: offer.rawTitle,
              promoPrice: promoPrice.toFixed(2),
              regularPrice: regularPrice ? regularPrice.toFixed(2) : null,
              quantity: quantity.toFixed(3),
              unit: offer.unit ?? null,
              sizeAmount: sizeAmount ? sizeAmount.toFixed(3) : null,
              sizeUnit: offer.sizeUnit ?? null,
              normalizedUnit,
              normalizedUnitPrice,
              loyaltyProgram: offer.loyaltyProgram ?? null,
              validFrom,
              validTo,
              productId: existing.productId ?? auto.productId,
              productVariantId: existing.productVariantId ?? auto.productVariantId,
            },
          });
          updated += 1;
        } else {
          const inserted = await tx.promotionalOffer.create({
            data: {
              merchantId,
              productId: auto.productId,
              productVariantId: auto.productVariantId,
              rawTitle: offer.rawTitle,
              promoPrice: promoPrice.toFixed(2),
              regularPrice: regularPrice ? regularPrice.toFixed(2) : null,
              quantity: quantity.toFixed(3),
              unit: offer.unit ?? null,
              sizeAmount: sizeAmount ? sizeAmount.toFixed(3) : null,
              sizeUnit: offer.sizeUnit ?? null,
              normalizedUnit,
              normalizedUnitPrice,
              loyaltyProgram: offer.loyaltyProgram ?? null,
              validFrom,
              validTo,
              source: 'FEED_SYNC',
              externalKey: offer.externalKey,
              createdById: actorId,
            },
          });
          createdIds.push(inserted.id);
          created += 1;
        }
      }

      await this.audit.record(
        {
          actorId,
          entityType: 'promotional_offer',
          entityId: actorId,
          action: 'promotional_offer.sync',
          after: { adapter: adapter.name, total: incoming.length, created, updated },
        },
        tx,
      );

      return { summary: { adapter: adapter.name, total: incoming.length, created, updated }, createdIds };
    });
    if (result.createdIds.length) void this.notifyMatchingBargains(result.createdIds);
    return result.summary;
  }

  async syncConfiguredFeed(dto: SyncLeafletFeedDto, actorId: string) {
    const feedUrl = dto.feedUrl?.trim() || this.config.get('LEAFLET_FEED_URL');
    if (!feedUrl) {
      throw new BadRequestException({
        error: 'LEAFLET_FEED_NOT_CONFIGURED',
        message: 'Set LEAFLET_FEED_URL or provide a feed URL to sync promotional offers',
      });
    }
    const adapter = new JsonFeedLeafletAdapter(feedUrl, this.fetchFn);
    try {
      return await this.syncFromAdapter(adapter, actorId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'LEAFLET_SYNC_FAILED';
      throw new BadRequestException({ error: 'LEAFLET_SYNC_FAILED', message: msg });
    }
  }
}
