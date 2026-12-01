import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { TransactionType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { AccountAccessService } from './account-access.service.js';
import type {
  CreatePaymentInstrumentDto,
  PaymentInstrumentQueryDto,
  UpdatePaymentInstrumentDto,
} from './payment-instruments.dto.js';

const instrumentInclude = {
  holders: { select: { personId: true }, orderBy: { personId: 'asc' as const } },
} as const;

type InstrumentRow = Prisma.PaymentInstrumentGetPayload<{ include: typeof instrumentInclude }>;

const instrumentView = (row: InstrumentRow) => ({
  id: row.id,
  accountId: row.accountId,
  label: row.label,
  kind: row.kind,
  holderPersonIds: row.holders.map(({ personId }) => personId),
  archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

@Injectable()
export class PaymentInstrumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
  ) {}

  list(accountId: string, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);
      this.access.requireRead(scope, accountId);
      const rows = await db.paymentInstrument.findMany({
        where: { accountId },
        include: instrumentInclude,
        orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { label: 'asc' }, { id: 'asc' }],
      });
      return { items: rows.map(instrumentView), canManage: scope.owned.includes(accountId) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  listAccessible(query: PaymentInstrumentQueryDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);
      const accountIds = query.minimumAccess === 'WRITE' ? scope.write : scope.read;
      if (!accountIds.length) return [];
      const rows = await db.paymentInstrument.findMany({
        where: {
          accountId: { in: accountIds },
          ...(query.includeArchived ? {} : { archivedAt: null, account: { archivedAt: null } }),
        },
        include: instrumentInclude,
        orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { label: 'asc' }, { id: 'asc' }],
      });
      return rows.map(instrumentView);
    }, { isolationLevel: 'RepeatableRead' });
  }

  create(accountId: string, dto: CreatePaymentInstrumentDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const account = await this.requireOwner(db, accountId, actorId);
      if (dto.kind === 'DEBIT_CARD' && account.type !== 'BANK') {
        throw new BadRequestException({ error: 'BANK_ACCOUNT_REQUIRED', message: 'Debit cards require a bank account' });
      }
      if (dto.kind === 'CREDIT_CARD' && account.type !== 'CREDIT_CARD') {
        throw new BadRequestException({
          error: 'CREDIT_CARD_ACCOUNT_REQUIRED',
          message: 'Credit cards require a credit card account',
        });
      }
      const holderIds = this.normalizeIds(dto.holderPersonIds ?? []);
      await this.requireActivePersons(db, holderIds, 'INVALID_CARDHOLDER');
      const created = await db.paymentInstrument.create({
        data: {
          accountId,
          label: this.label(dto.label),
          kind: dto.kind,
          ...(holderIds.length ? { holders: { create: holderIds.map((personId) => ({ personId })) } } : {}),
        },
        include: instrumentInclude,
      });
      const after = instrumentView(created);
      await this.audit.record(
        { actorId, entityType: 'payment_instrument', entityId: created.id, action: 'payment_instrument.create', after },
        db,
      );
      return after;
    });
  }

  update(accountId: string, id: string, dto: UpdatePaymentInstrumentDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      await this.requireOwner(db, accountId, actorId);
      const beforeRow = await db.paymentInstrument.findUnique({
        where: { accountId_id: { accountId, id } },
        include: instrumentInclude,
      });
      if (!beforeRow) throw new NotFoundException();
      if (beforeRow.updatedAt.getTime() !== Date.parse(dto.updatedAt)) throw new ConflictException();
      const before = instrumentView(beforeRow);
      const archivedAt = dto.archived === true ? (beforeRow.archivedAt ?? new Date()) : dto.archived === false ? null : undefined;

      let holderReplace: Prisma.PaymentInstrumentPersonUpdateManyWithoutPaymentInstrumentNestedInput | undefined;
      if (dto.holderPersonIds !== undefined) {
        const nextIds = this.normalizeIds(dto.holderPersonIds);
        const existing = new Set(before.holderPersonIds);
        const added = nextIds.filter((personId) => !existing.has(personId));
        await this.requireActivePersons(db, added, 'INVALID_CARDHOLDER');
        holderReplace = {
          deleteMany: {},
          ...(nextIds.length ? { create: nextIds.map((personId) => ({ personId })) } : {}),
        };
      }

      const updated = await db.paymentInstrument.update({
        where: { id },
        data: {
          label: dto.label === undefined ? undefined : this.label(dto.label),
          archivedAt,
          ...(holderReplace ? { holders: holderReplace } : {}),
          updatedAt: new Date(Math.max(Date.now(), beforeRow.updatedAt.getTime() + 1)),
        },
        include: instrumentInclude,
      });
      const after = instrumentView(updated);
      await this.audit.record(
        { actorId, entityType: 'payment_instrument', entityId: id, action: 'payment_instrument.update', before, after },
        db,
      );
      return after;
    });
  }

  /** Called under the same account lock as card management and ledger writes. */
  async assignment(
    db: Prisma.TransactionClient,
    type: TransactionType,
    accountId: string | null,
    selection?: string | null,
    before?: { accountId: string | null; paymentInstrumentId: string | null },
  ): Promise<string | null> {
    if (selection === undefined) return before && before.accountId === accountId ? before.paymentInstrumentId : null;
    if (selection === null) return null;
    const id = selection.toLowerCase();
    if (type !== 'EXPENSE' || !accountId) {
      throw new BadRequestException({ error: 'INVALID_PAYMENT_INSTRUMENT', message: 'Choose an active card on this account' });
    }
    if (before && before.accountId === accountId && before.paymentInstrumentId === id) return id;
    const active = await db.paymentInstrument.findFirst({
      where: { id, accountId, archivedAt: null },
      select: { id: true },
    });
    if (!active) {
      throw new BadRequestException({ error: 'INVALID_PAYMENT_INSTRUMENT', message: 'Choose an active card on this account' });
    }
    return active.id;
  }

  /** Validates optional payer attribution for expenses. Unchanged payers stay valid after deactivation. */
  async payerAssignment(
    db: Prisma.TransactionClient,
    type: TransactionType,
    selection?: string | null,
    before?: { payerPersonId: string | null },
  ): Promise<string | null> {
    if (selection === undefined) return before?.payerPersonId ?? null;
    if (selection === null) return null;
    const id = selection.toLowerCase();
    if (type !== 'EXPENSE') throw new BadRequestException({ error: 'INVALID_PAYER', message: 'Choose an active person' });
    if (before?.payerPersonId === id) return id;
    const active = await db.person.findFirst({ where: { id, isActive: true }, select: { id: true } });
    if (!active) throw new BadRequestException({ error: 'INVALID_PAYER', message: 'Choose an active person' });
    return active.id;
  }

  private async requireOwner(db: Prisma.TransactionClient, accountId: string, actorId: string) {
    await this.access.lockAccounts(db, [accountId]);
    const scope = await this.access.scope(actorId, db);
    if (!scope.see.includes(accountId)) throw new NotFoundException();
    if (!scope.owned.includes(accountId)) {
      throw new ForbiddenException({ error: 'ACCOUNT_OWNER_REQUIRED', message: 'Only an account owner can manage cards' });
    }
    const account = await db.account.findUnique({ where: { id: accountId }, select: { id: true, type: true } });
    if (!account) throw new NotFoundException();
    return account;
  }

  private async requireActivePersons(db: Prisma.TransactionClient, ids: string[], code: string) {
    if (!ids.length) return;
    const count = await db.person.count({ where: { id: { in: ids }, isActive: true } });
    if (count !== ids.length) throw new BadRequestException({ error: code, message: 'Choose an active person' });
  }

  private normalizeIds(ids: string[]) {
    return [...new Set(ids.map((id) => id.toLowerCase()))];
  }

  private label(raw: string) {
    const label = raw.trim();
    if (!label) throw new BadRequestException();
    return label;
  }
}
