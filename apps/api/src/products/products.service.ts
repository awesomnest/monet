import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { effectiveLineTotal, normalizedPriceObservation, priceLineFields } from '../receipts/price-observation.js';
import { CreateProductDto, PriceHistoryQueryDto, ProductQueryDto, UpdateProductDto } from './products.dto.js';

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
    private readonly categories: CategoriesService,
  ) {}

  async list(q: ProductQueryDto) {
    const where: any = {};

    if (q.brandId) {
      where.brandId = q.brandId;
    }
    if (q.categoryId) {
      where.categoryId = q.categoryId;
    }
    if (!q.includeInactive) {
      where.isActive = true;
    }
    if (q.search?.trim()) {
      const words = q.search.trim().split(/\s+/);
      where.AND = words.map((word) => ({
        OR: [
          { name: { contains: word, mode: 'insensitive' } },
          { brand: { name: { contains: word, mode: 'insensitive' } } },
          { category: { nameEn: { contains: word, mode: 'insensitive' } } },
          { category: { nameSk: { contains: word, mode: 'insensitive' } } },
        ],
      }));
    }

    const skip = (q.page - 1) * q.pageSize;

    const [items, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: {
          brand: true,
          category: true,
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: q.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      items,
      total,
      page: q.page,
      pageSize: q.pageSize,
      totalPages: Math.ceil(total / q.pageSize),
    };
  }

  async get(id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        brand: true,
        category: true,
        variants: {
          orderBy: { name: 'asc' },
        },
      },
    });
    if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');
    return product;
  }

  async priceHistory(id: string, { page, pageSize }: PriceHistoryQueryDto, actorId: string) {
    const { read } = await this.access.scope(actorId);
    const product = await this.prisma.product.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        brand: true,
        defaultUnit: true,
        receiptItems: {
          where: {
            kind: 'ITEM',
            quantity: { gt: 0 },
            OR: [
              { reviewedTotalPrice: { gt: 0 } },
              { reviewedTotalPrice: null, totalPrice: { gt: 0 } },
            ],
            receipt: { ...readableReceipts(read), status: { in: ['PROCESSED', 'NEEDS_REVIEW'] }, occurredOn: { not: null } },
          },
          select: {
            ...priceLineFields,
            id: true,
            productVariant: { select: { ...priceLineFields.productVariant.select, name: true } },
            receipt: {
              select: {
                id: true,
                occurredOn: true,
                merchant: { select: { id: true, name: true } },
              },
            },
          },
          orderBy: [{ receipt: { occurredOn: 'desc' } }, { receipt: { issuedAt: 'desc' } }, { receiptId: 'desc' }, { position: 'asc' }],
        },
      },
    });
    if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');

    const start = (page - 1) * pageSize;
    const latestPrices = new Set<string>();
    const items = [];
    const comparison = [];
    for (const [index, item] of product.receiptItems.entries()) {
      const { merchant, occurredOn, id: receiptId } = item.receipt;
      const visible = index >= start && index < start + pageSize;
      if (!visible && !merchant) continue;
      const normalized = normalizedPriceObservation(item, product.defaultUnit);
      const shopUnit = merchant && normalized ? `${merchant.id}:${normalized.unit}` : null;
      const latest = shopUnit !== null && !latestPrices.has(shopUnit);
      if (!visible && !latest) continue;

      const total = effectiveLineTotal(item);
      if (total.lte(0)) continue;
      const observation = {
        id: item.id,
        receiptId,
        occurredOn: occurredOn!.toISOString().slice(0, 10),
        merchant,
        variant: item.productVariant?.name ?? null,
        shelfUnitPrice: total.div(item.quantity.toString()).toFixed(4),
        normalizedUnitPrice: normalized?.unitPrice.toFixed(4) ?? null,
        normalizedUnit: normalized?.unit ?? null,
      };
      if (visible) items.push(observation);
      if (latest) {
        latestPrices.add(shopUnit);
        comparison.push(observation);
      }
    }

    return {
      product: { id: product.id, name: product.name, brand: product.brand },
      items,
      comparison,
      total: product.receiptItems.length,
      page,
      pageSize,
      totalPages: Math.ceil(product.receiptItems.length / pageSize),
    };
  }

  async create(dto: CreateProductDto, actorId: string, transaction?: Prisma.TransactionClient) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('PRODUCT_NAME_REQUIRED');

    const create = async (tx: Prisma.TransactionClient) => {
      if (dto.brandId) {
        const brandExists = await tx.brand.findUnique({ where: { id: dto.brandId } });
        if (!brandExists) throw new NotFoundException('BRAND_NOT_FOUND');
      }
      if (dto.categoryId) await this.categories.requireActive(tx, dto.categoryId);

      const product = await tx.product.create({
        data: {
          name,
          brandId: dto.brandId ?? null,
          categoryId: dto.categoryId ?? null,
          defaultUnit: dto.defaultUnit ?? null,
        },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'product',
          entityId: product.id,
          action: 'product.create',
          after: product,
        },
        tx,
      );

      return product;
    };
    return transaction ? create(transaction) : this.prisma.$transaction(create);
  }

  async assignCategory(id: string, categoryId: string, actorId: string, tx: Prisma.TransactionClient) {
    await this.categories.requireActive(tx, categoryId);
    const before = await tx.product.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('PRODUCT_NOT_FOUND');
    const after = await tx.product.update({ where: { id }, data: { categoryId } });
    await this.audit.record({ actorId, entityType: 'product', entityId: id, action: 'product.update', before, after }, tx);
  }

  async update(id: string, dto: UpdateProductDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.product.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('PRODUCT_NOT_FOUND');

      if (before.updatedAt.toISOString() !== new Date(dto.updatedAt).toISOString()) {
        throw new ConflictException('CONCURRENT_UPDATE_CONFLICT');
      }

      if (dto.brandId) {
        const brandExists = await tx.brand.findUnique({ where: { id: dto.brandId } });
        if (!brandExists) throw new NotFoundException('BRAND_NOT_FOUND');
      }
      if (dto.categoryId && dto.categoryId.toLowerCase() !== before.categoryId) {
        await this.categories.requireActive(tx, dto.categoryId);
      }

      const after = await tx.product.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.brandId !== undefined ? { brandId: dto.brandId } : {}),
          ...(dto.categoryId !== undefined ? { categoryId: dto.categoryId } : {}),
          ...(dto.defaultUnit !== undefined ? { defaultUnit: dto.defaultUnit } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'product',
          entityId: id,
          action: 'product.update',
          before,
          after,
        },
        tx,
      );

      return after;
    });
  }

  async mergePreview(id: string, actorId: string) {
    const { read } = await this.access.scope(actorId);
    const source = await this.prisma.product.findUnique({
      where: { id },
      select: { _count: { select: { receiptItems: { where: { receipt: readableReceipts(read) } } } } },
    });
    if (!source) throw new NotFoundException('SOURCE_PRODUCT_NOT_FOUND');
    return { receiptItemCount: source._count.receiptItems };
  }

  async merge(sourceId: string, targetId: string, actorId: string, expectedReceiptItemCount?: number) {
    if (sourceId.toLowerCase() === targetId.toLowerCase()) {
      throw new BadRequestException('CANNOT_MERGE_PRODUCT_INTO_ITSELF');
    }

    return this.prisma.$transaction(async (tx) => {
      // Hold both products in a consistent order so new references wait for the merge.
      await tx.$queryRaw`
        SELECT id FROM products WHERE id IN (${sourceId}::uuid, ${targetId}::uuid)
        ORDER BY id FOR UPDATE
      `;
      const source = await tx.product.findUnique({ where: { id: sourceId } });
      if (!source) throw new NotFoundException('SOURCE_PRODUCT_NOT_FOUND');

      const target = await tx.product.findUnique({ where: { id: targetId } });
      if (!target) throw new NotFoundException('TARGET_PRODUCT_NOT_FOUND');

      const accounts = await tx.receipt.findMany({
        where: { items: { some: { productId: sourceId } } },
        select: { accountId: true }, distinct: ['accountId'],
      });
      await this.access.lockAccounts(tx, accounts.map(({ accountId }) => accountId));
      const scope = await this.access.scope(actorId, tx);
      for (const account of accounts) this.access.requireWrite(scope, account.accountId);

      // 1. Resolve Variant Merging first to satisfy unique constraint of variant names on the target product
      const sourceVariants = await tx.productVariant.findMany({ where: { productId: sourceId } });
      for (const variant of sourceVariants) {
        const targetVariant = await tx.productVariant.findFirst({
          where: { productId: targetId, name: variant.name },
        });

        if (targetVariant) {
          // Point all receipt items and mappings referencing the source variant to the target variant instead
          await tx.receiptItem.updateMany({
            where: { productVariantId: variant.id },
            data: { productVariantId: targetVariant.id },
          });

          await tx.itemMapping.updateMany({
            where: { productVariantId: variant.id },
            data: { productVariantId: targetVariant.id },
          });

          await tx.shoppingListItem.updateMany({
            where: { productVariantId: variant.id },
            data: { productVariantId: targetVariant.id },
          });

          await tx.promotionalOffer.updateMany({
            where: { productVariantId: variant.id },
            data: { productVariantId: targetVariant.id },
          });

          // Delete the redundant source variant
          await tx.productVariant.delete({ where: { id: variant.id } });
        } else {
          // Simply move the variant to the target product
          await tx.productVariant.update({
            where: { id: variant.id },
            data: { productId: targetId },
          });
        }
      }

      // 2. Move every receipt item, shopping list item, and promotional offer linked to the source.
      const { count: receiptItemCount } = await tx.receiptItem.updateMany({
        where: { productId: sourceId },
        data: { productId: targetId },
      });
      await tx.shoppingListItem.updateMany({
        where: { productId: sourceId },
        data: { productId: targetId },
      });
      await tx.promotionalOffer.updateMany({
        where: { productId: sourceId },
        data: { productId: targetId },
      });
      if (expectedReceiptItemCount !== undefined && receiptItemCount !== expectedReceiptItemCount) {
        throw new ConflictException({
          error: 'MERGE_RECEIPT_ITEM_COUNT_CHANGED',
          message: 'The number of receipt items has changed',
        });
      }

      // 3. Move/merge Item Mappings to the target product
      const sourceMappings = await tx.itemMapping.findMany({ where: { productId: sourceId } });
      for (const mapping of sourceMappings) {
        const duplicate = await tx.itemMapping.findFirst({
          where: {
            productId: targetId,
            merchantId: mapping.merchantId,
            normalizedName: mapping.normalizedName,
          },
        });

        if (duplicate) {
          // If the target product already has an identical mapping, delete the source mapping to avoid unique constraint violations
          await tx.itemMapping.delete({ where: { id: mapping.id } });
        } else {
          // Otherwise, safe to update it to point to target product
          await tx.itemMapping.update({
            where: { id: mapping.id },
            data: { productId: targetId },
          });
        }
      }

      // 3b. Move or deduplicate price alert rules pointing to the source product
      const sourceRules = await tx.priceAlertRule.findMany({ where: { productId: sourceId } });
      for (const rule of sourceRules) {
        if (rule.deletedAt !== null) {
          await tx.priceAlertRule.delete({ where: { id: rule.id } });
          continue;
        }
        const duplicate = await tx.priceAlertRule.findFirst({
          where: {
            productId: targetId,
            kind: rule.kind,
            unit: rule.unit,
            deletedAt: null,
          },
        });
        if (duplicate) {
          await tx.priceAlertRule.delete({ where: { id: rule.id } });
        } else {
          await tx.priceAlertRule.update({
            where: { id: rule.id },
            data: { productId: targetId },
          });
        }
      }

      // 4. Delete the source product
      await tx.product.delete({ where: { id: sourceId } });

      // 5. Audit log of the product merge
      await this.audit.record(
        {
          actorId,
          entityType: 'product',
          entityId: targetId,
          action: 'product.merge',
          before: { sourceId },
          after: { targetId },
        },
        tx,
      );

      return { success: true };
    });
  }
}
