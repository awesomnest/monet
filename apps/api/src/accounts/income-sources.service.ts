import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { TransactionType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { AccountAccessService } from './account-access.service.js';
import type { CreateIncomeSourceDto, UpdateIncomeSourceDto } from './income-sources.dto.js';

@Injectable()
export class IncomeSourcesService {
  constructor(private readonly prisma: PrismaService, private readonly access: AccountAccessService, private readonly audit: AuditService) {}

  list(accountId: string, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);
      this.access.requireRead(scope, accountId);
      const items = await db.incomeSource.findMany({ where: { accountId },
        orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { label: 'asc' }, { id: 'asc' }],
      });
      return { items, canManage: scope.owned.includes(accountId) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  create(accountId: string, dto: CreateIncomeSourceDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      await this.requireOwner(db, accountId, actorId);
      const after = await db.incomeSource.create({ data: { accountId, label: this.label(dto.label), kind: dto.kind } });
      await this.audit.record({ actorId, entityType: 'income_source', entityId: after.id, action: 'income_source.create', after }, db);
      return after;
    });
  }

  update(accountId: string, id: string, dto: UpdateIncomeSourceDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      await this.requireOwner(db, accountId, actorId);
      const before = await db.incomeSource.findUnique({ where: { accountId_id: { accountId, id } } });
      if (!before) throw new NotFoundException();
      if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) throw new ConflictException();
      const archivedAt = dto.archived === true ? before.archivedAt ?? new Date() : dto.archived === false ? null : undefined;
      const after = await db.incomeSource.update({ where: { id }, data: {
        label: dto.label === undefined ? undefined : this.label(dto.label), kind: dto.kind, archivedAt,
        updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)),
      } });
      await this.audit.record({ actorId, entityType: 'income_source', entityId: id, action: 'income_source.update', before, after }, db);
      return after;
    });
  }

  /** Called under the same account lock as source management and ledger writes. */
  async assignment(db: Prisma.TransactionClient, type: TransactionType, accountId: string, selection?: string | null,
    before?: { accountId: string; incomeSourceId: string | null }): Promise<string | null> {
    if (selection === undefined) return before?.accountId === accountId ? before.incomeSourceId : null;
    if (selection === null) return null;
    const id = selection.toLowerCase();
    if (type !== 'INCOME') throw new BadRequestException('INVALID_INCOME_SOURCE');
    if (before?.accountId === accountId && before.incomeSourceId === id) return id;
    const active = await db.incomeSource.findFirst({ where: { id, accountId, archivedAt: null }, select: { id: true } });
    if (!active) throw new BadRequestException('INVALID_INCOME_SOURCE');
    return active.id;
  }

  private async requireOwner(db: Prisma.TransactionClient, accountId: string, actorId: string) {
    await this.access.lockAccounts(db, [accountId]);
    const scope = await this.access.scope(actorId, db);
    if (!scope.see.includes(accountId)) throw new NotFoundException();
    if (!scope.owned.includes(accountId)) throw new ForbiddenException('ACCOUNT_OWNER_REQUIRED');
  }

  private label(raw: string) {
    const label = raw.trim();
    if (!label) throw new BadRequestException();
    return label;
  }
}
