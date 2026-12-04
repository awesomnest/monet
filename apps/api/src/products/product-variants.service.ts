import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { CreateProductVariantDto, UpdateProductVariantDto } from './products.dto.js';
import { normalizeComparable } from './item-mappings.service.js';

@Injectable()
export class ProductVariantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(id: string) {
    const variant = await this.prisma.productVariant.findUnique({
      where: { id },
      include: { product: true },
    });
    if (!variant) throw new NotFoundException('VARIANT_NOT_FOUND');
    return variant;
  }

  async findOrCreate(dto: CreateProductVariantDto, actorId: string, tx: Prisma.TransactionClient) {
    const product = await tx.product.findUnique({ where: { id: dto.productId } });
    if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');

    const name = dto.name.trim();
    if (!name) throw new BadRequestException('VARIANT_NAME_REQUIRED');

    const targetNorm = normalizeComparable(name);
    const existingVariants = await tx.productVariant.findMany({ where: { productId: dto.productId } });
    const matched =
      existingVariants.find((entry) => entry.name === name)
      ?? existingVariants.find((entry) => normalizeComparable(entry.name) === targetNorm);
    if (matched) {
      if (matched.sizeUnit === dto.sizeUnit && matched.sizeAmount.equals(dto.sizeAmount.replace(',', '.'))) {
        return matched;
      }
      throw new ConflictException('VARIANT_ALREADY_EXISTS_FOR_PRODUCT');
    }

    return this.create(dto, actorId, tx);
  }

  async create(dto: CreateProductVariantDto, actorId: string, transaction?: Prisma.TransactionClient) {
    const create = async (tx: Prisma.TransactionClient) => {
      const product = await tx.product.findUnique({ where: { id: dto.productId } });
      if (!product) throw new NotFoundException('PRODUCT_NOT_FOUND');

      const name = dto.name.trim();
      if (!name) throw new BadRequestException('VARIANT_NAME_REQUIRED');

      const existing = await tx.productVariant.findUnique({
        where: {
          productId_name: {
            productId: dto.productId,
            name,
          },
        },
      });
      if (existing) {
        throw new ConflictException('VARIANT_ALREADY_EXISTS_FOR_PRODUCT');
      }

      const variant = await tx.productVariant.create({
        data: {
          productId: dto.productId,
          name,
          sizeAmount: dto.sizeAmount.replace(',', '.'),
          sizeUnit: dto.sizeUnit,
          barcode: dto.barcode?.trim() ?? null,
        },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'product_variant',
          entityId: variant.id,
          action: 'product_variant.create',
          after: variant,
        },
        tx,
      );

      return variant;
    };
    return transaction ? create(transaction) : this.prisma.$transaction(create);
  }

  async update(id: string, dto: UpdateProductVariantDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.productVariant.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('VARIANT_NOT_FOUND');

      if (before.updatedAt.toISOString() !== new Date(dto.updatedAt).toISOString()) {
        throw new ConflictException('CONCURRENT_UPDATE_CONFLICT');
      }

      const name = dto.name !== undefined ? dto.name.trim() : before.name;

      if (dto.name !== undefined && name !== before.name) {
        const existing = await tx.productVariant.findUnique({
          where: {
            productId_name: {
              productId: before.productId,
              name,
            },
          },
        });
        if (existing) {
          throw new ConflictException('VARIANT_ALREADY_EXISTS_FOR_PRODUCT');
        }
      }

      const after = await tx.productVariant.update({
        where: { id },
        data: {
          name,
          ...(dto.sizeAmount !== undefined ? { sizeAmount: dto.sizeAmount } : {}),
          ...(dto.sizeUnit !== undefined ? { sizeUnit: dto.sizeUnit } : {}),
          ...(dto.barcode !== undefined ? { barcode: dto.barcode?.trim() ?? null } : {}),
        },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'product_variant',
          entityId: id,
          action: 'product_variant.update',
          before,
          after,
        },
        tx,
      );

      return after;
    });
  }
}
