import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AuditService } from '../audit/audit.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { round2 } from '../transactions/money.js';
import { AccountAccessService } from './account-access.service.js';
import { AccountsService } from './accounts.service.js';
import type { AllocateSavingsGoalDto, CreateSavingsGoalDto, UpdateSavingsGoalDto } from './savings-goals.dto.js';

const GOAL_ACCOUNT_TYPES = new Set(['SAVINGS', 'CASH', 'BANK']);

export interface GoalMetrics {
  progressPct: string;
  remainingAmount: string;
  requiredMonthlySaving: string | null;
  status: 'COMPLETED' | 'OVERDUE' | 'ON_TRACK';
}

export function computeGoalMetrics(
  targetAmount: Decimal,
  allocatedAmount: Decimal,
  targetDateIso: string | null,
  todayIso: string,
): GoalMetrics {
  const remaining = Decimal.max(new Decimal(0), targetAmount.minus(allocatedAmount));
  const rawPct = targetAmount.gt(0) ? allocatedAmount.div(targetAmount).mul(100) : new Decimal(100);
  const progressPct = Decimal.min(new Decimal(100), Decimal.max(new Decimal(0), rawPct)).toFixed(1);

  if (remaining.isZero()) {
    return { progressPct: '100.0', remainingAmount: '0.00', requiredMonthlySaving: null, status: 'COMPLETED' };
  }

  if (!targetDateIso) {
    return { progressPct, remainingAmount: round2(remaining).toFixed(2), requiredMonthlySaving: null, status: 'ON_TRACK' };
  }

  if (targetDateIso < todayIso) {
    return {
      progressPct,
      remainingAmount: round2(remaining).toFixed(2),
      requiredMonthlySaving: round2(remaining).toFixed(2),
      status: 'OVERDUE',
    };
  }

  const [ty, tm, td] = todayIso.split('-').map(Number);
  const [gy, gm, gd] = targetDateIso.split('-').map(Number);
  const rawMonths = (gy! - ty!) * 12 + (gm! - tm!) + (gd! >= td! ? 0 : -1);
  const monthsRemaining = Math.max(1, rawMonths);
  const requiredMonthly = round2(remaining.div(monthsRemaining));
  return {
    progressPct,
    remainingAmount: round2(remaining).toFixed(2),
    requiredMonthlySaving: requiredMonthly.toFixed(2),
    status: 'ON_TRACK',
  };
}

function parseNonNegative(raw: string): Decimal {
  const val = round2(new Decimal(raw.replace(',', '.')));
  if (val.isNegative()) throw new BadRequestException({ error: 'INVALID_GOAL_AMOUNT', message: 'Amount cannot be negative' });
  return val;
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class SavingsGoalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly accounts: AccountsService,
    private readonly audit: AuditService,
  ) {}

  async list(actorId: string) {
    const todayIso = new Date().toISOString().slice(0, 10);
    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);
      const goals = await db.savingsGoal.findMany({
        where: { archivedAt: null, accountId: { in: scope.read } },
        include: { account: { select: { id: true, name: true, currency: true, type: true } } },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });

      const accountIds = [...new Set(goals.map((g) => g.accountId))];
      const accountSummaries: Record<
        string,
        { accountId: string; balance: string; totalAllocated: string; unallocatedBalance: string; overAllocated: boolean; currency: string }
      > = {};

      for (const accId of accountIds) {
        const balance = new Decimal(await this.accounts.balanceAt(accId, db));
        const accGoals = goals.filter((g) => g.accountId === accId);
        const totalAllocated = accGoals.reduce((sum, g) => sum.plus(g.allocatedAmount.toString()), new Decimal(0));
        const unallocated = balance.minus(totalAllocated);
        accountSummaries[accId] = {
          accountId: accId,
          balance: round2(balance).toFixed(2),
          totalAllocated: round2(totalAllocated).toFixed(2),
          unallocatedBalance: round2(unallocated).toFixed(2),
          overAllocated: unallocated.isNegative(),
          currency: accGoals[0]!.account.currency,
        };
      }

      return {
        items: goals.map((g) => this.serialize(g, todayIso)),
        accountSummaries: Object.values(accountSummaries),
      };
    });
  }

  async create(dto: CreateSavingsGoalDto, actorId: string) {
    const todayIso = new Date().toISOString().slice(0, 10);
    return this.prisma.$transaction(async (tx) => {
      const accountId = dto.accountId.toLowerCase();
      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, accountId);

      const account = await tx.account.findFirst({ where: { id: accountId, archivedAt: null } });
      if (!account) throw new NotFoundException();
      if (!GOAL_ACCOUNT_TYPES.has(account.type)) {
        throw new BadRequestException({
          error: 'GOAL_ACCOUNT_TYPE_INVALID',
          message: 'Savings goals can only be created on SAVINGS, CASH, or BANK accounts',
        });
      }

      const targetAmount = parseNonNegative(dto.targetAmount);
      if (targetAmount.isZero()) {
        throw new BadRequestException({ error: 'INVALID_GOAL_AMOUNT', message: 'Target amount must be positive' });
      }
      const allocatedAmount = dto.allocatedAmount ? parseNonNegative(dto.allocatedAmount) : new Decimal(0);
      const targetDate = dto.targetDate ? parseCalendarDate(dto.targetDate) : null;
      if (dto.targetDate && !targetDate) throw new BadRequestException();

      const created = await tx.savingsGoal.create({
        data: {
          accountId,
          name: dto.name.trim(),
          targetAmount: targetAmount.toFixed(2),
          allocatedAmount: allocatedAmount.toFixed(2),
          targetDate,
          isEmergencyFund: dto.isEmergencyFund ?? false,
          sortOrder: dto.sortOrder ?? 0,
        },
        include: { account: { select: { id: true, name: true, currency: true, type: true } } },
      });

      const view = this.serialize(created, todayIso);
      await this.audit.record(
        { actorId, entityType: 'savings_goal', entityId: created.id, action: 'savings_goal.create', after: view },
        tx,
      );
      return view;
    });
  }

  async update(id: string, dto: UpdateSavingsGoalDto, actorId: string) {
    const todayIso = new Date().toISOString().slice(0, 10);
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.savingsGoal.findFirst({
        where: { id: id.toLowerCase(), archivedAt: null },
        include: { account: { select: { id: true, name: true, currency: true, type: true } } },
      });
      if (!existing) throw new NotFoundException();
      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, existing.accountId);

      const targetAmount = dto.targetAmount ? parseNonNegative(dto.targetAmount) : new Decimal(existing.targetAmount.toString());
      if (targetAmount.isZero()) {
        throw new BadRequestException({ error: 'INVALID_GOAL_AMOUNT', message: 'Target amount must be positive' });
      }
      const targetDate = dto.targetDate !== undefined ? (dto.targetDate ? parseCalendarDate(dto.targetDate) : null) : existing.targetDate;
      if (dto.targetDate && !targetDate) throw new BadRequestException();

      const before = this.serialize(existing, todayIso);
      const updated = await tx.savingsGoal.update({
        where: { id: existing.id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : existing.name,
          targetAmount: targetAmount.toFixed(2),
          targetDate,
          isEmergencyFund: dto.isEmergencyFund ?? existing.isEmergencyFund,
          sortOrder: dto.sortOrder ?? existing.sortOrder,
        },
        include: { account: { select: { id: true, name: true, currency: true, type: true } } },
      });

      const after = this.serialize(updated, todayIso);
      await this.audit.record(
        { actorId, entityType: 'savings_goal', entityId: updated.id, action: 'savings_goal.update', before, after },
        tx,
      );
      return after;
    });
  }

  async allocate(id: string, dto: AllocateSavingsGoalDto, actorId: string) {
    if (dto.delta === undefined && dto.allocatedAmount === undefined) {
      throw new BadRequestException({ error: 'ALLOCATION_AMOUNT_REQUIRED', message: 'Provide delta or allocatedAmount' });
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.savingsGoal.findFirst({
        where: { id: id.toLowerCase(), archivedAt: null },
        include: { account: { select: { id: true, name: true, currency: true, type: true } } },
      });
      if (!existing) throw new NotFoundException();
      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, existing.accountId);

      const current = new Decimal(existing.allocatedAmount.toString());
      const next =
        dto.allocatedAmount !== undefined
          ? parseNonNegative(dto.allocatedAmount)
          : round2(current.plus(new Decimal(dto.delta!.replace(',', '.'))));
      if (next.isNegative()) {
        throw new BadRequestException({ error: 'INVALID_GOAL_AMOUNT', message: 'Allocated amount cannot be negative' });
      }

      const before = this.serialize(existing, todayIso);
      const updated = await tx.savingsGoal.update({
        where: { id: existing.id },
        data: { allocatedAmount: next.toFixed(2) },
        include: { account: { select: { id: true, name: true, currency: true, type: true } } },
      });
      const after = this.serialize(updated, todayIso);
      await this.audit.record(
        { actorId, entityType: 'savings_goal', entityId: updated.id, action: 'savings_goal.allocate', before, after },
        tx,
      );
      return after;
    });
  }

  async archive(id: string, actorId: string) {
    const todayIso = new Date().toISOString().slice(0, 10);
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.savingsGoal.findFirst({
        where: { id: id.toLowerCase(), archivedAt: null },
        include: { account: { select: { id: true, name: true, currency: true, type: true } } },
      });
      if (!existing) throw new NotFoundException();
      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, existing.accountId);

      const before = this.serialize(existing, todayIso);
      await tx.savingsGoal.update({
        where: { id: existing.id },
        data: { archivedAt: new Date() },
      });
      await this.audit.record(
        { actorId, entityType: 'savings_goal', entityId: existing.id, action: 'savings_goal.archive', before },
        tx,
      );
      return { ok: true };
    });
  }

  private serialize(
    row: Prisma.SavingsGoalGetPayload<{ include: { account: { select: { id: true; name: true; currency: true; type: true } } } }>,
    todayIso: string,
  ) {
    const target = new Decimal(row.targetAmount.toString());
    const allocated = new Decimal(row.allocatedAmount.toString());
    const targetDateIso = row.targetDate ? isoDate(row.targetDate) : null;
    const metrics = computeGoalMetrics(target, allocated, targetDateIso, todayIso);
    return {
      id: row.id,
      accountId: row.accountId,
      account: row.account,
      name: row.name,
      targetAmount: target.toFixed(2),
      allocatedAmount: allocated.toFixed(2),
      targetDate: targetDateIso,
      isEmergencyFund: row.isEmergencyFund,
      sortOrder: row.sortOrder,
      ...metrics,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
