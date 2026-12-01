import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { CreateBrandDto, UpdateBrandDto } from './products.dto.js';

const BRAND_ALREADY_EXISTS = { error: 'BRAND_ALREADY_EXISTS', message: 'A brand with that name already exists' };

@Injectable()
export class BrandsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    return this.prisma.brand.findMany({
      orderBy: { name: 'asc' },
    });
  }

  async get(id: string) {
    const brand = await this.prisma.brand.findUnique({
      where: { id },
    });
    if (!brand) throw new NotFoundException('BRAND_NOT_FOUND');
    return brand;
  }

  async create(dto: CreateBrandDto, actorId: string) {
    const name = dto.name.trim();

    return this.prisma.$transaction(async (tx) => {
      // Serialize name checks and writes, including inserts with different casing.
      await tx.$executeRaw`LOCK TABLE brands IN SHARE ROW EXCLUSIVE MODE`;
      const existing = await tx.brand.findFirst({
        where: { name: { equals: name, mode: 'insensitive' } },
      });
      if (existing) {
        throw new ConflictException(BRAND_ALREADY_EXISTS);
      }

      const brand = await tx.brand.create({
        data: { name },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'brand',
          entityId: brand.id,
          action: 'brand.create',
          after: brand,
        },
        tx,
      );

      return brand;
    });
  }

  async update(id: string, dto: UpdateBrandDto, actorId: string) {
    const name = dto.name.trim();

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE brands IN SHARE ROW EXCLUSIVE MODE`;
      const before = await tx.brand.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('BRAND_NOT_FOUND');

      if (before.updatedAt.toISOString() !== new Date(dto.updatedAt).toISOString()) {
        throw new ConflictException('CONCURRENT_UPDATE_CONFLICT');
      }

      // Prevent case-insensitive duplicates
      const existing = await tx.brand.findFirst({
        where: {
          name: { equals: name, mode: 'insensitive' },
          id: { not: id },
        },
      });
      if (existing) {
        throw new ConflictException(BRAND_ALREADY_EXISTS);
      }

      const after = await tx.brand.update({
        where: { id },
        data: { name, updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)) },
      });

      await this.audit.record(
        {
          actorId,
          entityType: 'brand',
          entityId: id,
          action: 'brand.update',
          before,
          after,
        },
        tx,
      );

      return after;
    });
  }
}
