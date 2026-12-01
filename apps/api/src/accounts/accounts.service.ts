import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AuditService } from '../audit/audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { MoneyError, round2, toMoneyString } from '../transactions/money.js';
import { AccountAccessService, eligibleOwner, type AccountScope } from './account-access.service.js';
import type { AccountQueryDto, BalancePreviewDto, CreateAccountDto, ReconcileBalanceDto, RecoverAccountDto, UpdateAccountDto } from './accounts.dto.js';

interface BalanceRow {
  id: string;
  balance: string;
  valuationAdjustments: string;
}

interface ComputedBalance {
  balance: string;
  valuationAdjustments: string;
}

@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccountAccessService,
  ) {}

  /**
   * Balance = opening balance + signed effect of transactions dated on or after the opening
   * date (plan section 8). Computed in one query so it is always consistent, never stored.
   */
  private async balances(ids: string[], db: Prisma.TransactionClient, through?: Date): Promise<Map<string, ComputedBalance>> {
    if (!ids.length) return new Map();
    const cutoff = through ? Prisma.sql`AND t.occurred_on <= ${through.toISOString().slice(0, 10)}::date` : Prisma.empty;
    const adjustmentCutoff = through ? Prisma.sql`AND j.occurred_on <= ${through.toISOString().slice(0, 10)}::date` : Prisma.empty;
    const rows = await db.$queryRaw<BalanceRow[]>`
      SELECT a.id::text AS id,
             (a.opening_balance + COALESCE(postings.amount, 0) + COALESCE(adjustments.amount, 0))::text AS balance,
             COALESCE(adjustments.valuation_amount, 0)::text AS "valuationAdjustments"
        FROM accounts a
        LEFT JOIN LATERAL (
          SELECT SUM(CASE
            WHEN t.type = 'INCOME' AND t.account_id = a.id THEN t.account_amount
            WHEN t.type IN ('EXPENSE', 'TRANSFER') AND t.account_id = a.id THEN -t.account_amount
            WHEN t.type = 'TRANSFER' AND t.to_account_id = a.id THEN t.to_amount
            ELSE 0 END) AS amount
          FROM transactions t
          WHERE t.deleted_at IS NULL AND t.affects_balance
            AND t.occurred_on >= a.opening_date ${cutoff}
            AND (t.account_id = a.id OR t.to_account_id = a.id)
        ) postings ON true
        LEFT JOIN LATERAL (
          SELECT SUM(j.amount) AS amount,
                 SUM(CASE WHEN j.kind = 'VALUATION' THEN j.amount ELSE 0 END) AS valuation_amount
            FROM balance_adjustments j
          WHERE j.account_id = a.id AND j.occurred_on >= a.opening_date ${adjustmentCutoff}
        ) adjustments ON true
       WHERE a.id = ANY(${ids}::uuid[])`;
    return new Map(
      rows.map((row) => [
        row.id,
        {
          balance: toMoneyString(new Decimal(row.balance)),
          valuationAdjustments: toMoneyString(new Decimal(row.valuationAdjustments)),
        },
      ]),
    );
  }

  async balanceAt(id: string, db: Prisma.TransactionClient, through?: Date): Promise<string> {
    const map = await this.balances([id], db, through);
    return map.get(id)?.balance ?? '0.00';
  }

  private view(
    a: Prisma.AccountGetPayload<{ include: { owners: true } }>,
    computed: ComputedBalance, scope: AccountScope,
  ) {
    const ownerPersonIds = a.owners.map(({ personId }) => personId);
    const isInvestment = a.type === 'INVESTMENT';
    const unrealizedGain = isInvestment ? computed.valuationAdjustments : null;
    const investedAmount = isInvestment
      ? toMoneyString(new Decimal(computed.balance).minus(computed.valuationAdjustments))
      : null;
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      currency: a.currency,
      openingBalance: toMoneyString(a.openingBalance),
      defaultAffectsBalance: a.defaultAffectsBalance,
      openingDate: a.openingDate.toISOString().slice(0, 10),
      ownerPersonId: ownerPersonIds.length === 1 ? ownerPersonIds[0]! : null,
      ownerPersonIds,
      othersAccess: a.othersAccess,
      access: scope.write.includes(a.id) ? 'WRITE' as const : 'READ' as const,
      canManage: scope.owned.includes(a.id),
      transferLabel: scope.owned.includes(a.id) ? a.transferLabel : null,
      archived: a.archivedAt !== null,
      balance: computed.balance,
      investedAmount,
      unrealizedGain,
      loan: a.type === 'LOAN'
        ? {
            lenderName: a.lenderName,
            originalPrincipal: a.originalPrincipal ? toMoneyString(a.originalPrincipal) : null,
            interestRatePct: a.interestRatePct ? a.interestRatePct.toFixed(4).replace(/\.?0+$/, '') : null,
            maturityDate: a.maturityDate ? a.maturityDate.toISOString().slice(0, 10) : null,
            monthlyPayment: a.monthlyPayment ? toMoneyString(a.monthlyPayment) : null,
          }
        : null,
      updatedAt: a.updatedAt.toISOString(),
    };
  }

  async readable(actorId: string, includeArchived: boolean, db: Prisma.TransactionClient = this.prisma) {
    const scope = await this.access.scope(actorId, db);
    const accounts = await db.account.findMany({
      where: { id: { in: scope.read }, ...(includeArchived ? {} : { archivedAt: null }) },
      orderBy: [{ archivedAt: 'asc' }, { name: 'asc' }], include: { owners: true },
    });
    const balances = await this.balances(accounts.map((account) => account.id), db);
    return accounts.map((account) => this.view(account, balances.get(account.id)!, scope));
  }

  async list(query: AccountQueryDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const readable = await this.readable(actorId, query.includeArchived ?? false, db);
      if (query.minimumAccess === 'WRITE') return readable.filter((account) => account.access === 'WRITE');
      if (query.minimumAccess === 'READ') return readable;
      const scope = await this.access.scope(actorId, db);
      const labels = await db.account.findMany({
        where: {
          id: { in: scope.see.filter((id) => !scope.read.includes(id)) },
          ...(query.includeArchived ? {} : { archivedAt: null }),
        },
        select: { id: true, name: true, type: true }, orderBy: { name: 'asc' },
      });
      return [...readable, ...labels.map((label) => ({ ...label, access: 'SEE' as const }))];
    }, { isolationLevel: 'RepeatableRead' });
  }

  async get(id: string, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);
      if (!scope.see.includes(id)) throw new NotFoundException();
      const account = await db.account.findUniqueOrThrow({ where: { id }, include: { owners: true } });
      if (!scope.read.includes(id)) return { id, name: account.name, type: account.type, access: 'SEE' as const };
      const balances = await this.balances([id], db);
      return this.view(account, balances.get(id)!, scope);
    }, { isolationLevel: 'RepeatableRead' });
  }

  async transferDestinations(actorId: string) {
    const scope = await this.access.scope(actorId);
    if (!scope.write.length) return [];
    const accounts = await this.prisma.account.findMany({
      where: { archivedAt: null }, orderBy: { name: 'asc' },
      select: { id: true, name: true, currency: true, transferLabel: true },
    });
    const options = accounts.map((account) => scope.read.includes(account.id)
      ? { id: account.id, name: account.name, currency: account.currency }
      : { id: this.access.opaqueDestination(account.id, actorId), name: scope.see.includes(account.id) ? account.name : account.transferLabel, currency: null });
    return options.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  }

  private async ownerIds(dto: CreateAccountDto | UpdateAccountDto, actorId: string, tx: Prisma.TransactionClient, existing?: string[]) {
    if (dto.ownerPersonIds !== undefined && dto.ownerPersonId !== undefined) throw new BadRequestException('USE_ONE_OWNER_FIELD');
    if (dto.ownerPersonId !== undefined && (existing?.length ?? 0) > 1) throw new ConflictException('USE_JOINT_OWNERS');
    const defaultOwner = existing === undefined &&
      await tx.person.findFirst({ where: { ...eligibleOwner, userId: actorId }, select: { id: true } });
    const selection = dto.ownerPersonIds ?? (dto.ownerPersonId !== undefined
      ? (dto.ownerPersonId ? [dto.ownerPersonId] : [])
      : existing ?? (defaultOwner ? [defaultOwner.id] : []));
    const ids = [...new Set(selection.map((id) => id.toLowerCase()))];
    const found = await tx.person.findMany({ where: { id: { in: ids } }, select: { id: true } });
    if (found.length !== ids.length) throw new NotFoundException();
    if (!(await tx.person.count({ where: { ...eligibleOwner, id: { in: ids } } }))) {
      throw new BadRequestException('ELIGIBLE_OWNER_REQUIRED');
    }
    return ids;
  }

  private loanFields(type: string, loan: CreateAccountDto['loan']) {
    if (loan === undefined) return {};
    if (loan === null) {
      return {
        lenderName: null,
        originalPrincipal: null,
        interestRatePct: null,
        maturityDate: null,
        monthlyPayment: null,
      };
    }
    const hasValues = Boolean(
      loan.lenderName?.trim() ||
      loan.originalPrincipal ||
      loan.interestRatePct ||
      loan.maturityDate ||
      loan.monthlyPayment,
    );
    if (type !== 'LOAN') {
      if (hasValues) {
        throw new BadRequestException({ error: 'LOAN_ACCOUNT_REQUIRED', message: 'Loan details require a loan account' });
      }
      return {};
    }
    const parsePositive = (raw: string | null | undefined, field: string) => {
      if (raw === undefined) return undefined;
      if (raw === null) return null;
      const value = round2(new Decimal(raw.replace(',', '.')));
      if (!value.gt(0)) throw new MoneyError(field);
      return value.toFixed(2);
    };
    let interestRatePct: string | null | undefined;
    if (loan.interestRatePct !== undefined) {
      if (loan.interestRatePct === null) {
        interestRatePct = null;
      } else {
        const rate = new Decimal(loan.interestRatePct.replace(',', '.')).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
        if (rate.isNegative() || rate.gt(100)) throw new BadRequestException();
        interestRatePct = rate.toFixed(4);
      }
    }
    return {
      ...(loan.lenderName !== undefined ? { lenderName: loan.lenderName?.trim() || null } : {}),
      ...(loan.originalPrincipal !== undefined ? { originalPrincipal: parsePositive(loan.originalPrincipal, 'originalPrincipal') } : {}),
      ...(interestRatePct !== undefined ? { interestRatePct } : {}),
      ...(loan.maturityDate !== undefined
        ? { maturityDate: loan.maturityDate ? new Date(`${loan.maturityDate}T00:00:00.000Z`) : null }
        : {}),
      ...(loan.monthlyPayment !== undefined ? { monthlyPayment: parsePositive(loan.monthlyPayment, 'monthlyPayment') } : {}),
    };
  }

  async create(dto: CreateAccountDto, actorId: string) {
    let opening: Decimal;
    let loanData: ReturnType<AccountsService['loanFields']>;
    try {
      opening = round2(new Decimal((dto.openingBalance ?? '0').replace(',', '.')));
      loanData = this.loanFields(dto.type, dto.loan);
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new MoneyError('openingBalance');
    }
    return this.prisma.$transaction(async (tx) => {
      const ownerPersonIds = await this.ownerIds(dto, actorId, tx);
      const account = await tx.account.create({
        data: {
          name: dto.name.trim(),
          type: dto.type,
          currency: dto.currency,
          openingBalance: opening.toFixed(2),
          defaultAffectsBalance: dto.defaultAffectsBalance,
          openingDate: new Date(`${dto.openingDate}T00:00:00.000Z`),
          ownerPersonId: ownerPersonIds.length === 1 ? ownerPersonIds[0] : null,
          owners: { createMany: { data: ownerPersonIds.map((personId) => ({ personId })) } },
          othersAccess: dto.othersAccess,
          transferLabel: dto.transferLabel?.trim() || null,
          ...loanData,
        },
        include: { owners: true },
      });
      await this.audit.record({ actorId, entityType: 'account', entityId: account.id, action: 'account.create', after: account }, tx);
      const scope = await this.access.scope(actorId, tx);
      if (!scope.read.includes(account.id)) return { id: account.id };
      return this.view(account, { balance: toMoneyString(account.openingBalance), valuationAdjustments: '0.00' }, scope);
    });
  }

  async update(id: string, dto: UpdateAccountDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.access.lockAccounts(tx, [id]);
      const scope = await this.access.scope(actorId, tx);
      if (!scope.owned.includes(id)) throw new ForbiddenException('ACCOUNT_OWNER_REQUIRED');
      const before = await tx.account.findUniqueOrThrow({ where: { id }, include: { owners: true } });
      if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) throw new ConflictException();
      const openingBalance = dto.openingBalance === undefined ? undefined : new Decimal(dto.openingBalance.replace(',', '.'));
      const openingDate = dto.openingDate === undefined ? undefined : new Date(`${dto.openingDate}T00:00:00Z`);
      const changedOpening = (openingBalance && !openingBalance.eq(before.openingBalance.toString())) ||
        (openingDate && openingDate.getTime() !== before.openingDate.getTime());
      if (changedOpening && (await tx.transaction.count({
        where: { OR: [{ accountId: id }, { toAccountId: id }] },
      }) || await tx.balanceAdjustment.count({ where: { accountId: id } }))) {
        throw new ConflictException('OPENING_VALUES_LOCKED');
      }
      let loanData: ReturnType<AccountsService['loanFields']>;
      try {
        loanData = this.loanFields(before.type, dto.loan);
      } catch (e) {
        if (e instanceof BadRequestException) throw e;
        throw new BadRequestException();
      }
      const ownerPersonIds = await this.ownerIds(dto, actorId, tx, before.owners.map(({ personId }) => personId));
      await tx.accountOwner.deleteMany({ where: { accountId: id, personId: { notIn: ownerPersonIds } } });
      const after = await tx.account.update({
        where: { id },
        data: {
          name: dto.name?.trim(),
          defaultAffectsBalance: dto.defaultAffectsBalance,
          openingBalance: openingBalance?.toFixed(2),
          openingDate,
          ownerPersonId: ownerPersonIds.length === 1 ? ownerPersonIds[0] : null,
          owners: { createMany: { data: ownerPersonIds.map((personId) => ({ personId })), skipDuplicates: true } },
          othersAccess: dto.othersAccess,
          transferLabel: dto.transferLabel === undefined ? undefined : dto.transferLabel?.trim() || null,
          ...loanData,
          archivedAt: dto.archived === undefined ? undefined : dto.archived ? new Date() : null,
          updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)),
        },
        include: { owners: true },
      });
      await this.audit.record({ actorId, entityType: 'account', entityId: id, action: 'account.update', before, after }, tx);
      const current = await this.access.scope(actorId, tx);
      if (!current.read.includes(id)) return { id };
      return this.view(after, (await this.balances([id], tx)).get(id)!, current);
    });
  }

  private async compareBalance(id: string, dto: BalancePreviewDto, actorId: string, tx: Prisma.TransactionClient) {
    this.access.requireWrite(await this.access.scope(actorId, tx), id);
    const account = await tx.account.findUnique({ where: { id }, select: { openingDate: true, currency: true, type: true } });
    if (!account) throw new NotFoundException();
    const date = new Date(`${dto.date}T00:00:00Z`);
    if (date < account.openingDate) throw new BadRequestException('BALANCE_DATE_BEFORE_OPENING');
    const ledgerBalance = new Decimal((await this.balances([id], tx, date)).get(id)!.balance);
    const bankBalance = new Decimal(dto.bankBalance.replace(',', '.'));
    return {
      accountType: account.type,
      date: dto.date, currency: account.currency, ledgerBalance: ledgerBalance.toFixed(2),
      bankBalance: bankBalance.toFixed(2), difference: bankBalance.minus(ledgerBalance).toFixed(2),
    };
  }

  async previewBalance(id: string, dto: BalancePreviewDto, actorId: string) {
    const { accountType: _type, ...result } = await this.prisma.$transaction(
      (tx) => this.compareBalance(id, dto, actorId, tx),
      { isolationLevel: 'RepeatableRead' },
    );
    return result;
  }

  async reconcile(id: string, dto: ReconcileBalanceDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.access.lockAccounts(tx, [id]);
      const { accountType, ...compared } = await this.compareBalance(id, dto, actorId, tx);
      const kind = dto.kind ?? (accountType === 'INVESTMENT' ? 'VALUATION' : 'RECONCILIATION');
      if (kind === 'VALUATION' && accountType !== 'INVESTMENT') {
        throw new BadRequestException({
          error: 'INVESTMENT_ACCOUNT_REQUIRED',
          message: 'Valuation updates require an investment account',
        });
      }
      if (new Decimal(compared.difference).isZero()) return { ...compared, kind, id: null };
      if (!new Decimal(compared.ledgerBalance).eq(dto.expectedBalance)) throw new ConflictException('BALANCE_PREVIEW_CHANGED');
      const adjustment = await tx.balanceAdjustment.create({
        data: {
          accountId: id, kind, occurredOn: new Date(`${dto.date}T00:00:00Z`), createdBy: actorId,
          bankBalance: compared.bankBalance, ledgerBalance: compared.ledgerBalance, amount: compared.difference,
        },
      });
      await this.audit.record({
        actorId, entityType: 'balance_adjustment', entityId: adjustment.id, action: 'account.reconcile',
        after: { accountId: id, kind, ...compared },
      }, tx);
      return { ...compared, kind, id: adjustment.id };
    });
  }

  async adjustments(id: string, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      this.access.requireRead(await this.access.scope(actorId, db), id);
      const rows = await db.balanceAdjustment.findMany({ where: { accountId: id },
        orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }], take: 50 });
      return rows.map((row) => ({
        id: row.id, kind: row.kind, date: row.occurredOn.toISOString().slice(0, 10),
        ledgerBalance: row.ledgerBalance.toFixed(2), bankBalance: row.bankBalance.toFixed(2), amount: row.amount.toFixed(2),
      }));
    }, { isolationLevel: 'RepeatableRead' });
  }

  ownerOptions() {
    return this.prisma.person.findMany({ where: eligibleOwner, select: { id: true, name: true, userId: true }, orderBy: { name: 'asc' } });
  }

  async recoveryQueue(actorId: string) {
    await this.requireRecoveryAdmin(actorId, this.prisma);
    const scope = await this.access.scope(actorId);
    const accounts = await this.prisma.account.findMany({
      where: { owners: { none: { person: eligibleOwner } } },
      select: { id: true, name: true, type: true, othersAccess: true, archivedAt: true, updatedAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return accounts.map(({ name, ...account }) => ({ ...account, ...(scope.read.includes(account.id) ? { name } : {}) }));
  }

  private async requireRecoveryAdmin(actorId: string, tx: Prisma.TransactionClient) {
    if (!await tx.user.count({ where: { id: actorId, role: 'ADMIN', isActive: true } })) throw new ForbiddenException();
  }

  async recover(id: string, dto: RecoverAccountDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireRecoveryAdmin(actorId, tx);
      await this.access.lockAccounts(tx, [id]);
      const before = await tx.account.findUniqueOrThrow({ where: { id }, include: { owners: true } });
      if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt) ||
        await tx.accountOwner.count({ where: { accountId: id, person: eligibleOwner } })) {
        throw new ConflictException('ACCOUNT_RECOVERY_CHANGED');
      }
      const assigned = dto.action === 'ASSIGN_OWNER' ?
        await tx.person.findFirst({ where: { ...eligibleOwner, id: dto.ownerPersonId ?? '00000000-0000-0000-0000-000000000000' }, select: { id: true } })
        : null;
      if (dto.action === 'ASSIGN_OWNER' && (!assigned || before.othersAccess !== 'WRITE')) {
        throw new BadRequestException('ELIGIBLE_OWNER_REQUIRED');
      }
      const after = await tx.account.update({
        where: { id }, data: {
          othersAccess: dto.action === 'SHARE' ? 'WRITE' : undefined,
          archivedAt: dto.action === 'ARCHIVE' ? new Date() : undefined,
          owners: assigned ? { createMany: { data: { personId: assigned.id }, skipDuplicates: true } } : undefined,
          ownerPersonId: assigned ? (before.owners.length ? null : assigned.id) : undefined,
          updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)),
        }, include: { owners: true },
      });
      await this.audit.record({
        actorId, entityType: 'account', entityId: id, action: 'account.recover',
        before: { ...before, owners: before.owners.map(({ personId }) => personId) },
        after: { ...after, recoveryAction: dto.action },
      }, tx);
      return { id, updatedAt: after.updatedAt.toISOString() };
    });
  }
}
