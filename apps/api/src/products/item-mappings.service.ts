import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { CreateItemMappingDto, UpdateItemMappingDto } from './products.dto.js';

export function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeComparable(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

const MATCH_SIZE_RE = /(?<![\p{L}\d])\d+(?:[.,]\d+)?\s*(?:kg|dl|cl|ml|ks|g|l|pcs|pc|gr)(?![\p{L}\d])/giu;

export function stripSizeTokens(name: string): string {
  return name.replace(MATCH_SIZE_RE, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeMatchKey(name: string): string {
  return normalizeComparable(name)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

@Injectable()
export class ItemMappingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(merchantId?: string, options?: { recent?: boolean; limit?: number }) {
    const take = options?.limit ? Math.max(1, Math.min(200, Math.trunc(options.limit))) : undefined;
    return this.prisma.itemMapping.findMany({
      where: merchantId ? { merchantId } : undefined,
      include: {
        merchant: true,
        product: {
          include: {
            brand: true,
            category: { select: { id: true, nameSk: true, nameEn: true } },
          },
        },
        productVariant: true,
        confirmedUser: {
          select: { id: true, email: true },
        },
      },
      orderBy: options?.recent ? [{ updatedAt: 'desc' }, { id: 'desc' }] : [{ normalizedName: 'asc' }],
      ...(take ? { take } : {}),
    });
  }

  async get(id: string) {
    const mapping = await this.prisma.itemMapping.findUnique({
      where: { id },
      include: {
        merchant: true,
        product: {
          include: { brand: true },
        },
        productVariant: true,
        confirmedUser: {
          select: { id: true, email: true },
        },
      },
    });
    if (!mapping) throw new NotFoundException('MAPPING_NOT_FOUND');
    return mapping;
  }

  async create(dto: CreateItemMappingDto, actorId: string) {
    const normName = normalizeName(dto.normalizedName);

    return this.prisma.$transaction(async (tx) => {
      // Validate Product
      const product = await tx.product.findUnique({ where: { id: dto.productId } });
      if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');

      // Validate Variant if provided
      if (dto.productVariantId) {
        const variant = await tx.productVariant.findUnique({ where: { id: dto.productVariantId } });
        if (!variant) throw new NotFoundException('VARIANT_NOT_FOUND');
        if (variant.productId !== dto.productId) {
          throw new ConflictException('VARIANT_DOES_NOT_BELONG_TO_PRODUCT');
        }
      }

      // Validate Merchant if provided
      if (dto.merchantId) {
        const merchant = await tx.merchant.findUnique({ where: { id: dto.merchantId } });
        if (!merchant) throw new NotFoundException('MERCHANT_NOT_FOUND');
      }

      // Check unique constraint: (merchant_id, normalized_name)
      const existing = await tx.itemMapping.findFirst({
        where: {
          merchantId: dto.merchantId ?? null,
          normalizedName: normName,
        },
      });
      if (existing) {
        throw new ConflictException('MAPPING_ALREADY_EXISTS');
      }

      const mapping = await tx.itemMapping.create({
        data: {
          merchantId: dto.merchantId ?? null,
          normalizedName: normName,
          productId: dto.productId,
          productVariantId: dto.productVariantId ?? null,
          source: dto.source,
          confirmedBy: actorId,
        },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'item_mapping',
          entityId: mapping.id,
          action: 'item_mapping.create',
          after: mapping,
        },
        tx,
      );

      return mapping;
    });
  }

  async update(id: string, dto: UpdateItemMappingDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.itemMapping.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('MAPPING_NOT_FOUND');

      if (before.updatedAt.toISOString() !== new Date(dto.updatedAt).toISOString()) {
        throw new ConflictException('CONCURRENT_UPDATE_CONFLICT');
      }

      const productId = dto.productId !== undefined ? dto.productId : before.productId;
      const productVariantId = dto.productVariantId !== undefined ? dto.productVariantId : before.productVariantId;

      // Validate product
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');

      // Validate Variant
      if (productVariantId) {
        const variant = await tx.productVariant.findUnique({ where: { id: productVariantId } });
        if (!variant) throw new NotFoundException('VARIANT_NOT_FOUND');
        if (variant.productId !== productId) {
          throw new ConflictException('VARIANT_DOES_NOT_BELONG_TO_PRODUCT');
        }
      }

      const after = await tx.itemMapping.update({
        where: { id },
        data: {
          productId,
          productVariantId: productVariantId ?? null,
          ...(dto.source !== undefined ? { source: dto.source } : {}),
          confirmedBy: actorId,
        },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'item_mapping',
          entityId: id,
          action: 'item_mapping.update',
          before,
          after,
        },
        tx,
      );

      return after;
    });
  }

  async delete(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.itemMapping.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('MAPPING_NOT_FOUND');

      await tx.itemMapping.delete({ where: { id } });

      await this.audit.record(
        {
          actorId,
          entityType: 'item_mapping',
          entityId: id,
          action: 'item_mapping.delete',
          before,
        },
        tx,
      );

      return { success: true };
    });
  }
}
