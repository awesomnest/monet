import { AccountAccessService } from '../accounts/account-access.service.js';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { TagEntityType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import type {
  CreateTagDto,
  UpdateTagAssignmentsDto,
  UpdateTagDto,
} from './tags.dto.js';

export type TagLabel = { id: string; name: string };

const targetTables = {
  TRANSACTION: Prisma.sql`transactions`,
  RECEIPT_ITEM: Prisma.sql`receipt_items`,
  EVENT: Prisma.sql`events`,
} satisfies Record<TagEntityType, Prisma.Sql>;

@Injectable()
export class TagsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
  ) {}

  list() {
    return this.prisma.tag.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, updatedAt: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }

  async get(id: string, db: Prisma.TransactionClient = this.prisma) {
    const tag = await db.tag.findUnique({
      where: { id, deletedAt: null },
      select: { id: true, name: true, updatedAt: true },
    });
    if (!tag) throw new NotFoundException();
    return tag;
  }

  async create(dto: CreateTagDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const { id, name, updatedAt } = await tx.tag.create({
          data: { name: dto.name.trim() },
        });
        const after = { id, name, updatedAt };
        await this.audit.record(
          {
            actorId,
            entityType: 'tag',
            entityId: id,
            action: 'tag.create',
            after,
          },
          tx,
        );
        return after;
      });
    } catch (error) {
      throw this.translate(error);
    }
  }

  async update(id: string, dto: UpdateTagDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const before = await this.get(id, tx);
        if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt))
          throw new ConflictException();
        const { name, updatedAt } = await tx.tag.update({
          where: { id, deletedAt: null, updatedAt: before.updatedAt },
          data: {
            name: dto.name.trim(),
            updatedAt: new Date(
              Math.max(Date.now(), before.updatedAt.getTime() + 1),
            ),
          },
        });
        const after = { id: before.id, name, updatedAt };
        await this.audit.record(
          {
            actorId,
            entityType: 'tag',
            entityId: id,
            action: 'tag.update',
            before,
            after,
          },
          tx,
        );
        return after;
      });
    } catch (error) {
      throw this.translate(error);
    }
  }

  async remove(id: string, actorId: string): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const before = await this.get(id, tx);
        const { deletedAt } = await tx.tag.update({
          where: { id, updatedAt: before.updatedAt, deletedAt: null },
          data: { deletedAt: new Date() },
        });
        await this.audit.record(
          {
            actorId,
            entityType: 'tag',
            entityId: id,
            action: 'tag.delete',
            before,
            after: { ...before, deletedAt },
          },
          tx,
        );
      });
    } catch (error) {
      throw this.translate(error);
    }
  }

  async forTargets(
    db: Prisma.TransactionClient,
    entityType: TagEntityType,
    entityIds: string[],
  ): Promise<Map<string, TagLabel[]>> {
    const byTarget = new Map<string, TagLabel[]>();
    if (!entityIds.length) return byTarget;
    const links = await db.tagAssignment.findMany({
      where: {
        entityType,
        entityId: { in: entityIds },
        tag: { deletedAt: null },
      },
      select: { entityId: true, tag: { select: { id: true, name: true } } },
      orderBy: [{ tag: { name: 'asc' } }, { tagId: 'asc' }],
    });
    for (const { entityId, tag } of links) {
      const tags = byTarget.get(entityId);
      if (tags) tags.push(tag);
      else byTarget.set(entityId, [tag]);
    }
    return byTarget;
  }

  async updateAssignments(
    entityType: TagEntityType,
    rawId: string,
    dto: UpdateTagAssignmentsDto,
    actorId: string,
  ) {
    const id = rawId.toLowerCase();
    return this.prisma.$transaction(async (tx) => {
      const table = targetTables[entityType];
      const active =
        entityType === 'RECEIPT_ITEM'
          ? Prisma.empty
          : Prisma.sql`AND deleted_at IS NULL`;
      const [target] = await tx.$queryRaw<{ updatedAt: Date }[]>`
        SELECT updated_at AS "updatedAt" FROM ${table} WHERE id = ${id}::uuid ${active} FOR NO KEY UPDATE
      `;
      if (!target) throw new NotFoundException();
      if (entityType === 'TRANSACTION') {
        const row = await tx.transaction.findUniqueOrThrow({ where: { id }, select: { accountId: true, toAccountId: true } });
        await this.access.lockAccounts(tx, [row.accountId, row.toAccountId]);
        const scope = await this.access.scope(actorId, tx);
        this.access.requireWrite(scope, row.accountId);
        this.access.requireRead(scope, row.toAccountId);
      } else if (entityType === 'RECEIPT_ITEM') {
        const line = await tx.receiptItem.findUniqueOrThrow({ where: { id }, select: { receipt: { select: { accountId: true } } } });
        await this.access.lockAccounts(tx, [line.receipt.accountId]);
        this.access.requireWrite(await this.access.scope(actorId, tx), line.receipt.accountId);
      }
      if (target.updatedAt.getTime() !== Date.parse(dto.updatedAt))
        throw new ConflictException();
      const { tags, changed } = await this.replace(
        tx,
        entityType,
        id,
        dto.tagIds,
        actorId,
      );
      const updatedAt = changed
        ? new Date(Math.max(Date.now(), target.updatedAt.getTime() + 1))
        : target.updatedAt;
      if (changed)
        await tx.$executeRaw`UPDATE ${table} SET updated_at = ${updatedAt} WHERE id = ${id}::uuid`;
      return { tags, updatedAt };
    });
  }

  /** Call inside the owner's write transaction after creating or locking the target. */
  async replace(
    tx: Prisma.TransactionClient,
    entityType: TagEntityType,
    entityId: string,
    tagIds: string[] | undefined,
    actorId: string,
  ) {
    const before =
      (await this.forTargets(tx, entityType, [entityId])).get(entityId) ?? [];
    if (tagIds === undefined) return { tags: before, changed: false };

    const wanted = new Set(tagIds.map((id) => id.toLowerCase()));
    const existing = new Set(before.map(({ id }) => id));
    const added = [...wanted].filter((id) => !existing.has(id));
    const removed = [...existing].filter((id) => !wanted.has(id));
    if (!added.length && !removed.length)
      return { tags: before, changed: false };

    if (added.length) {
      // Keep new labels active through commit, even if another request deletes a tag.
      const ids = Prisma.join(added.map((id) => Prisma.sql`${id}::uuid`));
      const active = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM tags WHERE id IN (${ids}) AND deleted_at IS NULL ORDER BY id FOR SHARE
      `;
      if (active.length !== added.length) throw new NotFoundException();
      await tx.tagAssignment.createMany({
        data: added.map((tagId) => ({ tagId, entityType, entityId })),
      });
    }
    if (removed.length) {
      await tx.tagAssignment.deleteMany({
        where: { entityType, entityId, tagId: { in: removed } },
      });
    }

    const tags =
      (await this.forTargets(tx, entityType, [entityId])).get(entityId) ?? [];
    await this.audit.record(
      {
        actorId,
        entityType: 'tag_assignment',
        entityId,
        action: 'tag_assignment.update',
        before: { entityType, tagIds: [...existing] },
        after: { entityType, tagIds: tags.map(({ id }) => id) },
      },
      tx,
    );
    return { tags, changed: true };
  }

  /** Receipt lines can be physically removed when the imported evidence changes. */
  async removeReceiptItems(
    tx: Prisma.TransactionClient,
    itemIds: string[],
    actorId: string,
  ): Promise<void> {
    if (!itemIds.length) return;
    const ids = Prisma.join(itemIds.map((id) => Prisma.sql`${id}::uuid`));
    const removed = await tx.$queryRaw<{ entityId: string; tagId: string }[]>`
      DELETE FROM tag_assignments WHERE entity_type = 'RECEIPT_ITEM' AND entity_id IN (${ids})
      RETURNING entity_id AS "entityId", tag_id AS "tagId"
    `;
    for (const { entityId, tagId } of removed) {
      await this.audit.record(
        {
          actorId,
          entityType: 'tag_assignment',
          entityId,
          action: 'tag_assignment.delete',
          before: { entityType: 'RECEIPT_ITEM', tagId },
        },
        tx,
      );
    }
  }

  private translate(error: unknown): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        return new ConflictException({
          error: 'TAG_ALREADY_EXISTS',
          message: 'A tag with this name already exists',
        });
      }
      if (error.code === 'P2025') return new ConflictException();
    }
    return error;
  }
}
