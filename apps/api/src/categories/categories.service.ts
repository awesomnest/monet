import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Category, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { parseBilingualCategorySegment, parseCategorySuggestion } from './category-names.js';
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
    const parsed = parseCategorySuggestion({ name, nameSk, nameEn, parentName });
    if (!parsed) return null;

    await this.lockTree(tx);
    const rows = await tx.category.findMany({
      where: { deletedAt: null },
      select: { id: true, nameSk: true, nameEn: true, parentId: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });

    const parentMap = new Map(rows.map((row) => [row.id, row.parentId]));
    const depthOf = (id: string): number => {
      let depth = 0;
      let current: string | null = id;
      const seen = new Set<string>();
      while (current !== null && !seen.has(current)) {
        seen.add(current);
        depth++;
        current = parentMap.get(current) ?? null;
      }
      return depth;
    };

    const matchRows = (candidates: string[], underParentId: string | null) => {
      const lowered = new Set(candidates.map((value) => value.trim().toLowerCase()));
      const allMatches = rows.filter(
        (row) => lowered.has(row.nameSk.toLowerCase()) || lowered.has(row.nameEn.toLowerCase()),
      );
      if (underParentId) {
        const scoped = allMatches.filter((row) => row.parentId === underParentId);
        if (scoped.length > 0) return scoped;
      }
      return allMatches;
    };

    const createRow = async (parentId: string | null, sk: string, en: string) => {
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
      rows.push({ id: row.id, nameSk: row.nameSk, nameEn: row.nameEn, parentId: row.parentId });
      parentMap.set(row.id, row.parentId);
      return row.id;
    };

    const existingLeaf = matchRows(parsed.leafCandidates, null);
    if (existingLeaf.length === 1) return existingLeaf[0]!.id;
    if (existingLeaf.length > 1) {
      const lastParent = parsed.parentSegments.at(-1);
      if (lastParent) {
        const parentMatches = matchRows(lastParent.candidates, null);
        if (parentMatches.length === 1) {
          const underExpected = existingLeaf.find((row) => row.parentId === parentMatches[0]!.id);
          if (underExpected) return underExpected.id;
        }
      }
      return existingLeaf[0]!.id;
    }

    let currentParentId: string | null = null;
    let currentDepth = 0;

    const resolveOrCreateSegment = async (segment: {
      sk: string;
      en: string;
      candidates: string[];
      defaultParents: readonly string[];
    }): Promise<void> => {
      const matches = matchRows(segment.candidates, currentParentId);
      if (matches.length >= 1) {
        const scopedMatch = currentParentId
          ? matches.find((row) => row.parentId === currentParentId)
          : (matches.length === 1 ? matches[0] : matches.find((row) => row.parentId === null) ?? matches[0]);
        const picked = scopedMatch ?? matches[0]!;
        const pickedDepth = depthOf(picked.id);
        if (pickedDepth > 0 && pickedDepth < MAX_DEPTH) {
          currentParentId = picked.id;
          currentDepth = pickedDepth;
        }
        return;
      }

      if (currentParentId === null && segment.defaultParents.length > 0 && currentDepth < MAX_DEPTH - 1) {
        for (const plannedParentName of segment.defaultParents) {
          if (currentDepth >= MAX_DEPTH - 1) break;
          const plannedSegment = parseBilingualCategorySegment(plannedParentName);
          if (!plannedSegment) continue;
          const plannedMatches = matchRows(plannedSegment.candidates, currentParentId);
          if (plannedMatches.length >= 1) {
            const plannedDepth = depthOf(plannedMatches[0]!.id);
            if (plannedDepth > 0 && plannedDepth < MAX_DEPTH - 1) {
              currentParentId = plannedMatches[0]!.id;
              currentDepth = plannedDepth;
            }
          }
        }
      }

      if (currentDepth < MAX_DEPTH - 1) {
        currentParentId = await createRow(currentParentId, segment.sk, segment.en);
        currentDepth += 1;
      }
    };

    for (const segment of parsed.parentSegments) {
      if (currentDepth >= MAX_DEPTH - 1) break;
      await resolveOrCreateSegment(segment);
    }

    return createRow(currentParentId, parsed.nameSk, parsed.nameEn);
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
