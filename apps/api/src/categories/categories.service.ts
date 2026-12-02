import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Category, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import type { CreateCategoryDto, UpdateCategoryDto } from './categories.dto.js';

const MAX_DEPTH = 3;
const categoryView = ({
  id,
  nameSk,
  nameEn,
  parentId,
  deletedAt,
  updatedAt,
}: Category) => ({
  id,
  nameSk,
  nameEn,
  parentId,
  deleted: deletedAt !== null,
  updatedAt: updatedAt.toISOString(),
});

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(includeDeleted: boolean) {
    const rows = await this.prisma.category.findMany({
      where: includeDeleted ? {} : { deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { nameSk: 'asc' }, { id: 'asc' }],
    });
    return rows.map(categoryView);
  }

  async create(dto: CreateCategoryDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockTree(tx);
      const parentId = dto.parentId?.toLowerCase() ?? null;
      if (parentId) await this.validatePlacement(tx, parentId);
      const row = await tx.category.create({
        data: {
          parentId,
          nameSk: dto.nameSk.trim(),
          nameEn: dto.nameEn.trim(),
        },
      });
      const after = categoryView(row);
      await this.audit.record(
        {
          actorId,
          entityType: 'category',
          entityId: row.id,
          action: 'category.create',
          after,
        },
        tx,
      );
      return after;
    });
  }

  async update(id: string, dto: UpdateCategoryDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockTree(tx);
      const before = await tx.category.findUnique({
        where: { id, deletedAt: null },
      });
      if (!before) throw new NotFoundException();
      if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt))
        throw new ConflictException();

      const parentId =
        dto.parentId === undefined
          ? before.parentId
          : (dto.parentId?.toLowerCase() ?? null);
      if (parentId && parentId !== before.parentId)
        await this.validatePlacement(tx, parentId, before.id);
      const after = categoryView(
        await tx.category.update({
          where: { id },
          data: {
            nameSk: dto.nameSk?.trim(),
            nameEn: dto.nameEn?.trim(),
            parentId,
            updatedAt: new Date(
              Math.max(Date.now(), before.updatedAt.getTime() + 1),
            ),
          },
        }),
      );
      await this.audit.record(
        {
          actorId,
          entityType: 'category',
          entityId: id,
          action: 'category.update',
          before: categoryView(before),
          after,
        },
        tx,
      );
      return after;
    });
  }

  async remove(id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockTree(tx);
      const before = await tx.category.findUnique({
        where: { id, deletedAt: null },
      });
      if (!before) throw new NotFoundException();
      const child = await tx.category.findFirst({
        where: { parentId: id, deletedAt: null },
        select: { id: true },
      });
      if (child)
        throw new ConflictException({
          error: 'CATEGORY_HAS_CHILDREN',
          message: 'Category has active children',
        });
      const after = categoryView(
        await tx.category.update({
          where: { id },
          data: { deletedAt: new Date() },
        }),
      );
      await this.audit.record(
        {
          actorId,
          entityType: 'category',
          entityId: id,
          action: 'category.delete',
          before: categoryView(before),
          after,
        },
        tx,
      );
    });
  }

  /** A new assignment must see an active category through the caller's commit. */
  async requireActive(tx: Prisma.TransactionClient, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM categories WHERE id = ${id}::uuid AND deleted_at IS NULL FOR SHARE
    `;
    if (!rows.length) throw new NotFoundException();
  }

  async findOrCreateFromAi(
    {
      name,
      nameSk,
      nameEn,
      parentName,
    }: { name?: string; nameSk?: string; nameEn?: string; parentName?: string },
    actorId: string,
    tx: Prisma.TransactionClient,
  ): Promise<string | null> {
    const sk = (nameSk || name || nameEn || '').trim().slice(0, 100);
    const en = (nameEn || name || nameSk || '').trim().slice(0, 100);
    if (!sk || !en) return null;

    await this.lockTree(tx);
    const rows = await tx.category.findMany({
      where: { deletedAt: null },
      select: { id: true, nameSk: true, nameEn: true, parentId: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });

    const candidates = new Set(
      [name, sk, en].filter((value): value is string => Boolean(value?.trim())).map((value) => value.trim().toLowerCase()),
    );
    const existing = rows.filter(
      (row) => candidates.has(row.nameSk.toLowerCase()) || candidates.has(row.nameEn.toLowerCase()),
    );
    if (existing.length > 0) return existing[0]!.id;

    let parentId: string | null = null;
    const trimmedParent = parentName?.trim().toLowerCase();
    if (trimmedParent) {
      const parentMatches = rows.filter(
        (row) => row.nameSk.toLowerCase() === trimmedParent || row.nameEn.toLowerCase() === trimmedParent,
      );
      if (parentMatches.length === 1) {
        const byId = new Map(rows.map((row) => [row.id, row.parentId]));
        let depth = 0;
        let current: string | null = parentMatches[0]!.id;
        const seen = new Set<string>();
        while (current !== null && !seen.has(current)) {
          seen.add(current);
          depth++;
          current = byId.get(current) ?? null;
        }
        if (depth > 0 && depth < MAX_DEPTH) parentId = parentMatches[0]!.id;
      }
    }

    const row = await tx.category.create({
      data: { parentId, nameSk: sk, nameEn: en },
    });
    const after = categoryView(row);
    await this.audit.record(
      {
        actorId,
        entityType: 'category',
        entityId: row.id,
        action: 'category.create',
        after,
      },
      tx,
    );
    return row.id;
  }

  private async lockTree(tx: Prisma.TransactionClient): Promise<void> {
    // Serialise hierarchy writes, including moves of different rows that could form a cycle together.
    await tx.$executeRaw`LOCK TABLE categories IN SHARE ROW EXCLUSIVE MODE`;
  }

  private async validatePlacement(
    tx: Prisma.TransactionClient,
    parentId: string,
    id?: string,
  ): Promise<void> {
    const rows = await tx.category.findMany({
      where: { deletedAt: null },
      select: { id: true, parentId: true },
    });
    const parents = new Map(rows.map((row) => [row.id, row.parentId]));
    const ancestors = new Set<string>();
    let ancestor: string | null = parentId;
    while (ancestor !== null) {
      if (ancestor === id || ancestors.has(ancestor)) {
        throw new ConflictException({
          error: 'CATEGORY_CYCLE',
          message: 'Category parent would create a cycle',
        });
      }
      const next = parents.get(ancestor);
      if (next === undefined) throw new NotFoundException();
      ancestors.add(ancestor);
      ancestor = next;
    }

    let depth = ancestors.size + 1;
    let level = new Set(id ? [id] : []);
    while (depth <= MAX_DEPTH && level.size) {
      level = new Set(
        rows
          .filter((row) => row.parentId && level.has(row.parentId))
          .map((row) => row.id),
      );
      if (!level.size) break;
      depth++;
    }
    if (depth > MAX_DEPTH) {
      throw new BadRequestException({
        error: 'CATEGORY_DEPTH_EXCEEDED',
        message: 'Categories may have at most three levels',
      });
    }
  }
}
