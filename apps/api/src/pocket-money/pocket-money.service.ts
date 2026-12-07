import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountAccessService } from '../accounts/account-access.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { computeGoalMetrics } from '../accounts/savings-goals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { round2 } from '../transactions/money.js';
import type { CreateChildGoalDto, TogglePocketMoneyAccountDto } from './pocket-money.dto.js';

const POCKET_MONEY_TYPES = new Set(['CASH', 'SAVINGS']);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class PocketMoneyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly accounts: AccountsService,
    private readonly audit: AuditService,
  ) {}

  async summaryForChild(actorId: string) {
    const todayIso = new Date().toISOString().slice(0, 10);
    const user = await this.prisma.user.findFirst({
      where: { id: actorId, isActive: true, role: 'CHILD' },
      select: { person: { select: { id: true, name: true, isActive: true } } },
    });
    const person = user?.person?.isActive ? user.person : null;
    if (!person) return { personName: null, accounts: [] };

    const accounts = await this.prisma.account.findMany({
      where: {
        isPocketMoney: true,
        archivedAt: null,
        type: { in: ['CASH', 'SAVINGS'] },
        OR: [{ ownerPersonId: person.id }, { owners: { some: { personId: person.id } } }],
      },
      orderBy: [{ name: 'asc' }],
    });

    const resultAccounts = [];
    for (const acc of accounts) {
      const [balance, txs, allowances, goals] = await Promise.all([
        this.accounts.balanceAt(acc.id, this.prisma),
        this.prisma.transaction.findMany({
          where: {
            deletedAt: null,
            OR: [{ accountId: acc.id }, { toAccountId: acc.id }],
          },
          select: {
            id: true,
            type: true,
            accountId: true,
            toAccountId: true,
            accountAmount: true,
            toAmount: true,
            occurredOn: true,
            description: true,
          },
          orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }],
          take: 20,
        }),
        this.prisma.recurringRule.findMany({
          where: {
            deletedAt: null,
            isActive: true,
            OR: [
              { toAccountId: acc.id, type: 'TRANSFER' },
              { accountId: acc.id, type: 'INCOME' },
            ],
          },
          select: { id: true, name: true, frequency: true, nextRunOn: true, amount: true, currency: true },
          orderBy: [{ nextRunOn: 'asc' }],
        }),
        this.prisma.savingsGoal.findMany({
          where: { archivedAt: null, accountId: acc.id },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        }),
      ]);

      resultAccounts.push({
        id: acc.id,
        name: acc.name,
        type: acc.type,
        currency: acc.currency,
        balance,
        recentActivity: txs.map((tx) => {
          const isIncoming =
            tx.type === 'INCOME' || (tx.type === 'TRANSFER' && tx.toAccountId === acc.id);
          const amt =
            tx.type === 'TRANSFER' && tx.toAccountId === acc.id && tx.toAmount
              ? tx.toAmount.toFixed(2)
              : tx.accountAmount.toFixed(2);
          return {
            id: tx.id,
            occurredOn: isoDate(tx.occurredOn),
            direction: isIncoming ? ('IN' as const) : ('OUT' as const),
            amount: amt,
            currency: acc.currency,
            // Never expose counterparty household account names on transfers.
            label: tx.description?.trim() || (isIncoming ? 'Allowance' : 'Spending'),
          };
        }),
        upcomingAllowances: allowances.map((rule) => ({
          id: rule.id,
          name: rule.name,
          frequency: rule.frequency,
          nextRunOn: isoDate(rule.nextRunOn),
          amount: rule.amount.toFixed(2),
          currency: rule.currency,
        })),
        goals: goals.map((g) => {
          const target = new Decimal(g.targetAmount.toString());
          const allocated = new Decimal(g.allocatedAmount.toString());
          const targetDateIso = g.targetDate ? isoDate(g.targetDate) : null;
          return {
            id: g.id,
            name: g.name,
            targetAmount: target.toFixed(2),
            allocatedAmount: allocated.toFixed(2),
            targetDate: targetDateIso,
            ...computeGoalMetrics(target, allocated, targetDateIso, todayIso),
          };
        }),
      });
    }

    return { personName: person.name, accounts: resultAccounts };
  }

  async createChildGoal(dto: CreateChildGoalDto, actorId: string) {
    const todayIso = new Date().toISOString().slice(0, 10);
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: actorId, isActive: true, role: 'CHILD' },
        select: { person: { select: { id: true, isActive: true } } },
      });
      const personId = user?.person?.isActive ? user.person.id : null;
      if (!personId) throw new ForbiddenException();

      const accountId = dto.accountId.toLowerCase();
      const account = await tx.account.findFirst({
        where: {
          id: accountId,
          isPocketMoney: true,
          archivedAt: null,
          type: { in: ['CASH', 'SAVINGS'] },
          OR: [{ ownerPersonId: personId }, { owners: { some: { personId } } }],
        },
      });
      if (!account) throw new NotFoundException();

      const targetAmount = round2(new Decimal(dto.targetAmount.replace(',', '.')));
      if (targetAmount.lte(0)) {
        throw new BadRequestException({ error: 'INVALID_GOAL_AMOUNT', message: 'Target amount must be positive' });
      }
      const targetDate = dto.targetDate ? parseCalendarDate(dto.targetDate) : null;
      if (dto.targetDate && !targetDate) throw new BadRequestException();

      const created = await tx.savingsGoal.create({
        data: {
          accountId,
          name: dto.name.trim(),
          targetAmount: targetAmount.toFixed(2),
          allocatedAmount: '0.00',
          targetDate,
          isEmergencyFund: false,
        },
      });
      const metrics = computeGoalMetrics(targetAmount, new Decimal(0), targetDate ? isoDate(targetDate) : null, todayIso);
      const view = {
        id: created.id,
        accountId: created.accountId,
        name: created.name,
        targetAmount: targetAmount.toFixed(2),
        allocatedAmount: '0.00',
        targetDate: targetDate ? isoDate(targetDate) : null,
        ...metrics,
      };
      await this.audit.record(
        { actorId, entityType: 'savings_goal', entityId: created.id, action: 'pocket_money.goal.create', after: view },
        tx,
      );
      return view;
    });
  }

  async setPocketMoneyFlag(accountId: string, dto: TogglePocketMoneyAccountDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const id = accountId.toLowerCase();
      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, id);

      const account = await tx.account.findFirst({ where: { id, archivedAt: null } });
      if (!account) throw new NotFoundException();

      if (dto.isPocketMoney && !POCKET_MONEY_TYPES.has(account.type)) {
        throw new BadRequestException({
          error: 'POCKET_MONEY_ACCOUNT_TYPE_INVALID',
          message: 'Only CASH or SAVINGS accounts can be marked as pocket-money accounts',
        });
      }

      const nextOwnerPersonId =
        dto.ownerPersonId !== undefined ? (dto.ownerPersonId?.toLowerCase() ?? null) : account.ownerPersonId;
      if (nextOwnerPersonId) {
        const person = await tx.person.findFirst({ where: { id: nextOwnerPersonId, isActive: true } });
        if (!person) throw new NotFoundException();
      }

      const before = { isPocketMoney: account.isPocketMoney, ownerPersonId: account.ownerPersonId };
      const updated = await tx.account.update({
        where: { id },
        data: { isPocketMoney: dto.isPocketMoney, ownerPersonId: nextOwnerPersonId },
      });
      const after = { isPocketMoney: updated.isPocketMoney, ownerPersonId: updated.ownerPersonId };
      await this.audit.record(
        { actorId, entityType: 'account', entityId: id, action: 'account.pocket_money.update', before, after },
        tx,
      );
      return { id, ...after };
    });
  }
}
