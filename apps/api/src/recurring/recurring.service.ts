import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountAccessService } from '../accounts/account-access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { LoanPaymentsService } from '../transactions/loan-payments.service.js';
import { type CurrencyCode, eurAtRate, parseMoney } from '../transactions/money.js';
import { transactionView } from '../transactions/transactions.service.js';
import type { ApproveRecurringOccurrenceDto, CreateRecurringRuleDto, UpdateRecurringRuleDto } from './recurring.dto.js';
import { advanceRecurringDate, diffCalendarDays } from './recurring-schedule.js';

const RULE_INCLUDE = {
  account: { select: { id: true, name: true, currency: true, type: true } },
  toAccount: { select: { id: true, name: true, currency: true, type: true } },
  loanAccount: { select: { id: true, name: true, currency: true, type: true } },
  category: { select: { id: true, nameSk: true, nameEn: true } },
  beneficiary: { select: { id: true, name: true } },
} satisfies Prisma.RecurringRuleInclude;

type RuleRow = Prisma.RecurringRuleGetPayload<{ include: typeof RULE_INCLUDE }>;

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

function serializeRule(row: RuleRow) {
  return {
    id: row.id,
    name: row.name,
    frequency: row.frequency,
    interval: row.interval,
    dayOfMonth: row.dayOfMonth,
    dayOfWeek: row.dayOfWeek,
    nextRunOn: isoDate(row.nextRunOn),
    endOn: row.endOn ? isoDate(row.endOn) : null,
    reminderDaysBefore: row.reminderDaysBefore,
    bookingMode: row.bookingMode,
    isActive: row.isActive,
    type: row.type,
    accountId: row.accountId,
    account: row.account,
    toAccountId: row.toAccountId,
    toAccount: row.toAccount,
    loanAccountId: row.loanAccountId,
    loanAccount: row.loanAccount,
    templateId: row.templateId,
    amount: row.amount.toFixed(2),
    principalAmount: row.principalAmount ? row.principalAmount.toFixed(2) : null,
    interestAmount: row.interestAmount ? row.interestAmount.toFixed(2) : null,
    currency: row.currency,
    categoryId: row.categoryId,
    category: row.category,
    incomeSourceId: row.incomeSourceId,
    paymentInstrumentId: row.paymentInstrumentId,
    payerPersonId: row.payerPersonId,
    beneficiaryId: row.beneficiaryId,
    beneficiary: row.beneficiary,
    description: row.description,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class RecurringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly audit: AuditService,
    private readonly categories: CategoriesService,
    private readonly rates: ExchangeRatesService,
    private readonly loanPayments: LoanPaymentsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async list(actorId: string) {
    const scope = await this.access.scope(actorId);
    const rules = await this.prisma.recurringRule.findMany({
      where: {
        deletedAt: null,
        accountId: { in: scope.read },
        AND: [
          { OR: [{ toAccountId: null }, { toAccountId: { in: scope.read } }] },
          { OR: [{ loanAccountId: null }, { loanAccountId: { in: scope.read } }] },
        ],
      },
      include: RULE_INCLUDE,
      orderBy: [{ isActive: 'desc' }, { nextRunOn: 'asc' }, { name: 'asc' }],
    });
    const pendingOccurrences = await this.prisma.recurringOccurrence.findMany({
      where: {
        status: 'PENDING',
        ruleId: { in: rules.map((r) => r.id) },
      },
      include: { rule: { select: { id: true, name: true, currency: true, type: true, accountId: true } } },
      orderBy: [{ dueOn: 'asc' }],
    });

    return {
      items: rules.map(serializeRule),
      pendingOccurrences: pendingOccurrences.map((occ) => ({
        id: occ.id,
        ruleId: occ.ruleId,
        ruleName: occ.rule.name,
        type: occ.rule.type,
        accountId: occ.rule.accountId,
        dueOn: isoDate(occ.dueOn),
        amount: occ.amount.toFixed(2),
        currency: occ.rule.currency,
        inboxItemId: occ.inboxItemId,
      })),
    };
  }

  async create(dto: CreateRecurringRuleDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const scope = await this.access.scope(actorId, tx);
      const accountId = dto.accountId.toLowerCase();
      const toAccountId = dto.toAccountId?.toLowerCase() ?? null;
      const loanAccountId = dto.loanAccountId?.toLowerCase() ?? null;

      this.access.requireWrite(scope, accountId);
      if (toAccountId) this.access.requireWrite(scope, toAccountId);
      if (loanAccountId) this.access.requireWrite(scope, loanAccountId);

      const account = await tx.account.findFirst({ where: { id: accountId, archivedAt: null } });
      if (!account) throw new NotFoundException();

      if (dto.type === 'TRANSFER') {
        if (!toAccountId || toAccountId === accountId) {
          throw new BadRequestException({ error: 'TRANSFER_TARGET_REQUIRED', message: 'Transfer rules require a different target account' });
        }
        const target = await tx.account.findFirst({ where: { id: toAccountId, archivedAt: null } });
        if (!target) throw new NotFoundException();
        if (target.currency !== account.currency) {
          throw new BadRequestException({ error: 'TRANSFER_CURRENCY_MISMATCH', message: 'Recurring transfers require matching currencies' });
        }
      }

      if (loanAccountId) {
        const loan = await tx.account.findFirst({ where: { id: loanAccountId, archivedAt: null, type: 'LOAN' } });
        if (!loan) throw new NotFoundException();
      }

      const nextRunOn = parseCalendarDate(dto.nextRunOn);
      if (!nextRunOn) throw new BadRequestException();
      const endOn = dto.endOn ? parseCalendarDate(dto.endOn) : null;
      if (endOn && endOn < nextRunOn) {
        throw new BadRequestException({ error: 'INVALID_END_DATE', message: 'End date cannot be before next run date' });
      }

      const amount = parseMoney(dto.amount);
      const principal = dto.principalAmount ? parseMoney(dto.principalAmount) : null;
      const interest = dto.interestAmount ? parseMoney(dto.interestAmount) : null;

      const categoryId = dto.categoryId?.toLowerCase() ?? null;
      if (categoryId) await this.categories.requireActive(tx, categoryId);

      const beneficiaryId = dto.beneficiaryId?.toLowerCase() ?? null;
      if (beneficiaryId && !(await tx.person.findFirst({ where: { id: beneficiaryId, isActive: true } }))) {
        throw new NotFoundException();
      }

      const dayOfMonth = dto.dayOfMonth ?? (dto.frequency !== 'WEEKLY' ? Number(dto.nextRunOn.slice(8, 10)) : null);

      const created = await tx.recurringRule.create({
        data: {
          name: dto.name.trim(),
          frequency: dto.frequency,
          interval: dto.interval ?? 1,
          dayOfMonth,
          dayOfWeek: dto.dayOfWeek ?? null,
          nextRunOn,
          endOn,
          reminderDaysBefore: dto.reminderDaysBefore ?? 3,
          bookingMode: dto.bookingMode ?? 'APPROVE_IN_INBOX',
          isActive: dto.isActive ?? true,
          type: dto.type,
          accountId,
          toAccountId: dto.type === 'TRANSFER' ? toAccountId : null,
          loanAccountId,
          templateId: dto.templateId?.toLowerCase() ?? null,
          amount: amount.toFixed(2),
          principalAmount: principal ? principal.toFixed(2) : null,
          interestAmount: interest ? interest.toFixed(2) : null,
          currency: account.currency,
          categoryId,
          incomeSourceId: dto.incomeSourceId?.toLowerCase() ?? null,
          paymentInstrumentId: dto.paymentInstrumentId?.toLowerCase() ?? null,
          payerPersonId: dto.payerPersonId?.toLowerCase() ?? null,
          beneficiaryId,
          description: dto.description?.trim() || null,
          createdBy: actorId,
        },
        include: RULE_INCLUDE,
      });

      const view = serializeRule(created);
      await this.audit.record(
        { actorId, entityType: 'recurring_rule', entityId: created.id, action: 'recurring_rule.create', after: view },
        tx,
      );
      return view;
    });
  }

  async update(id: string, dto: UpdateRecurringRuleDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.recurringRule.findFirst({
        where: { id: id.toLowerCase(), deletedAt: null },
        include: RULE_INCLUDE,
      });
      if (!existing) throw new NotFoundException();

      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, existing.accountId);
      if (existing.toAccountId) this.access.requireWrite(scope, existing.toAccountId);
      if (existing.loanAccountId) this.access.requireWrite(scope, existing.loanAccountId);

      const nextRunOn = dto.nextRunOn ? parseCalendarDate(dto.nextRunOn) : existing.nextRunOn;
      if (!nextRunOn) throw new BadRequestException();
      const endOn = dto.endOn !== undefined ? (dto.endOn ? parseCalendarDate(dto.endOn) : null) : existing.endOn;
      if (endOn && endOn < nextRunOn) {
        throw new BadRequestException({ error: 'INVALID_END_DATE', message: 'End date cannot be before next run date' });
      }

      const categoryId = dto.categoryId !== undefined ? (dto.categoryId?.toLowerCase() ?? null) : existing.categoryId;
      if (categoryId) await this.categories.requireActive(tx, categoryId);

      const beneficiaryId = dto.beneficiaryId !== undefined ? (dto.beneficiaryId?.toLowerCase() ?? null) : existing.beneficiaryId;
      if (beneficiaryId && !(await tx.person.findFirst({ where: { id: beneficiaryId, isActive: true } }))) {
        throw new NotFoundException();
      }

      const before = serializeRule(existing);
      const updated = await tx.recurringRule.update({
        where: { id: existing.id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : existing.name,
          frequency: dto.frequency ?? existing.frequency,
          interval: dto.interval ?? existing.interval,
          dayOfMonth: dto.dayOfMonth !== undefined ? dto.dayOfMonth : existing.dayOfMonth,
          dayOfWeek: dto.dayOfWeek !== undefined ? dto.dayOfWeek : existing.dayOfWeek,
          nextRunOn,
          endOn,
          reminderDaysBefore: dto.reminderDaysBefore ?? existing.reminderDaysBefore,
          bookingMode: dto.bookingMode ?? existing.bookingMode,
          isActive: dto.isActive ?? existing.isActive,
          amount: dto.amount ? parseMoney(dto.amount).toFixed(2) : existing.amount,
          principalAmount:
            dto.principalAmount !== undefined
              ? dto.principalAmount
                ? parseMoney(dto.principalAmount).toFixed(2)
                : null
              : existing.principalAmount,
          interestAmount:
            dto.interestAmount !== undefined
              ? dto.interestAmount
                ? parseMoney(dto.interestAmount).toFixed(2)
                : null
              : existing.interestAmount,
          categoryId,
          beneficiaryId,
          description: dto.description !== undefined ? (dto.description?.trim() || null) : existing.description,
        },
        include: RULE_INCLUDE,
      });

      const after = serializeRule(updated);
      await this.audit.record(
        { actorId, entityType: 'recurring_rule', entityId: updated.id, action: 'recurring_rule.update', before, after },
        tx,
      );
      return after;
    });
  }

  async remove(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.recurringRule.findFirst({
        where: { id: id.toLowerCase(), deletedAt: null },
        include: RULE_INCLUDE,
      });
      if (!existing) throw new NotFoundException();

      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, existing.accountId);

      const before = serializeRule(existing);
      await tx.recurringRule.update({
        where: { id: existing.id },
        data: { deletedAt: new Date(), isActive: false },
      });
      await this.audit.record(
        { actorId, entityType: 'recurring_rule', entityId: existing.id, action: 'recurring_rule.delete', before },
        tx,
      );
      return { ok: true };
    });
  }

  async runNow(ruleId: string, actorId: string) {
    const rule = await this.prisma.recurringRule.findFirst({
      where: { id: ruleId.toLowerCase(), deletedAt: null },
      include: RULE_INCLUDE,
    });
    if (!rule) throw new NotFoundException();
    const scope = await this.access.scope(actorId);
    this.access.requireWrite(scope, rule.accountId);
    if (rule.toAccountId) this.access.requireWrite(scope, rule.toAccountId);
    if (rule.loanAccountId) this.access.requireWrite(scope, rule.loanAccountId);

    return this.triggerRuleOccurrence(rule, isoDate(rule.nextRunOn), actorId, true);
  }

  async approveOccurrence(occurrenceId: string, dto: ApproveRecurringOccurrenceDto, actorId: string) {
    const occ = await this.prisma.recurringOccurrence.findFirst({
      where: { id: occurrenceId.toLowerCase() },
      include: { rule: { include: RULE_INCLUDE } },
    });
    if (!occ) throw new NotFoundException();
    if (occ.status !== 'PENDING') {
      throw new BadRequestException({ error: 'OCCURRENCE_ALREADY_PROCESSED', message: 'This scheduled bill was already processed' });
    }
    const scope = await this.access.scope(actorId);
    this.access.requireWrite(scope, occ.rule.accountId);
    if (occ.rule.toAccountId) this.access.requireWrite(scope, occ.rule.toAccountId);
    if (occ.rule.loanAccountId) this.access.requireWrite(scope, occ.rule.loanAccountId);

    const amount = dto.amount ? parseMoney(dto.amount) : new Decimal(occ.amount.toString());
    const occurredOnIso = dto.occurredOn ?? isoDate(occ.dueOn);

    const booked = await this.bookRulePayment(occ.rule, occurredOnIso, amount, actorId);

    await this.prisma.$transaction(async (tx) => {
      await tx.recurringOccurrence.update({
        where: { id: occ.id },
        data: {
          status: 'BOOKED',
          amount: amount.toFixed(2),
          transactionId: booked.transactionId,
          loanPaymentGroupId: booked.loanPaymentGroupId,
          processedAt: new Date(),
        },
      });
      if (occ.inboxItemId) {
        await tx.inboxItem.updateMany({
          where: { id: occ.inboxItemId, status: 'OPEN' },
          data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedBy: actorId },
        });
      }
      await this.audit.record(
        {
          actorId,
          entityType: 'recurring_occurrence',
          entityId: occ.id,
          action: 'recurring_occurrence.approve',
          after: {
            ruleId: occ.ruleId,
            dueOn: occurredOnIso,
            amount: amount.toFixed(2),
            transactionId: booked.transactionId,
            loanPaymentGroupId: booked.loanPaymentGroupId,
          },
        },
        tx,
      );
    });

    return { id: occ.id, status: 'BOOKED', ...booked };
  }

  async skipOccurrence(occurrenceId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const occ = await tx.recurringOccurrence.findFirst({
        where: { id: occurrenceId.toLowerCase() },
        include: { rule: true },
      });
      if (!occ) throw new NotFoundException();
      if (occ.status !== 'PENDING') {
        throw new BadRequestException({ error: 'OCCURRENCE_ALREADY_PROCESSED', message: 'This scheduled bill was already processed' });
      }
      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, occ.rule.accountId);

      await tx.recurringOccurrence.update({
        where: { id: occ.id },
        data: { status: 'SKIPPED', processedAt: new Date() },
      });
      if (occ.inboxItemId) {
        await tx.inboxItem.updateMany({
          where: { id: occ.inboxItemId, status: 'OPEN' },
          data: { status: 'DISMISSED', resolvedAt: new Date(), resolvedBy: actorId },
        });
      }
      await this.audit.record(
        {
          actorId,
          entityType: 'recurring_occurrence',
          entityId: occ.id,
          action: 'recurring_occurrence.skip',
          after: { ruleId: occ.ruleId, dueOn: isoDate(occ.dueOn), status: 'SKIPPED' },
        },
        tx,
      );
      return { id: occ.id, status: 'SKIPPED' };
    });
  }

  /**
   * Daily BullMQ processor: processes due rules (`nextRunOn <= todayIso`) and sends due-bill reminders
   * for rules within their `reminderDaysBefore` window. Fully idempotent per `(ruleId, dueOn)`.
   */
  async processDueRules(todayIso: string): Promise<{ processed: number; remindersSent: number }> {
    const activeRules = await this.prisma.recurringRule.findMany({
      where: { deletedAt: null, isActive: true },
      include: RULE_INCLUDE,
    });

    let processed = 0;
    let remindersSent = 0;

    for (const rule of activeRules) {
      let currentDue = isoDate(rule.nextRunOn);
      const endIso = rule.endOn ? isoDate(rule.endOn) : null;

      // Process due occurrences (cap catch-up to 12 cycles per run).
      let cycles = 0;
      while (currentDue <= todayIso && (!endIso || currentDue <= endIso) && cycles < 12) {
        const res = await this.triggerRuleOccurrence(rule, currentDue, rule.createdBy, false);
        if (res.created) processed += 1;
        const nextIso = advanceRecurringDate(currentDue, rule.frequency, rule.interval, rule.dayOfMonth);
        if (nextIso <= currentDue) break;
        currentDue = nextIso;
        cycles += 1;
      }

      // Send upcoming bill reminder if within reminderDaysBefore window.
      if (rule.reminderDaysBefore > 0 && (!endIso || currentDue <= endIso)) {
        const daysUntil = diffCalendarDays(todayIso, currentDue);
        if (daysUntil >= 0 && daysUntil <= rule.reminderDaysBefore) {
          const sent = await this.sendBillReminder(rule, currentDue, daysUntil);
          if (sent > 0) remindersSent += sent;
        }
      }
    }

    return { processed, remindersSent };
  }

  private async triggerRuleOccurrence(
    rule: RuleRow,
    dueOnIso: string,
    actorId: string,
    forceBook: boolean,
  ): Promise<{ id: string; created: boolean; status: string; transactionId: string | null; inboxItemId: string | null }> {
    const dueDate = parseCalendarDate(dueOnIso)!;
    const existing = await this.prisma.recurringOccurrence.findUnique({
      where: { ruleId_dueOn: { ruleId: rule.id, dueOn: dueDate } },
    });
    if (existing) {
      return {
        id: existing.id,
        created: false,
        status: existing.status,
        transactionId: existing.transactionId,
        inboxItemId: existing.inboxItemId,
      };
    }

    const nextRunIso = advanceRecurringDate(dueOnIso, rule.frequency, rule.interval, rule.dayOfMonth);
    const nextRunDate = parseCalendarDate(nextRunIso)!;
    const shouldDeactivate = Boolean(rule.endOn && nextRunIso > isoDate(rule.endOn));

    if (forceBook || rule.bookingMode === 'AUTO_BOOK') {
      const amount = new Decimal(rule.amount.toString());
      const booked = await this.bookRulePayment(rule, dueOnIso, amount, actorId);
      const occ = await this.prisma.$transaction(async (tx) => {
        const created = await tx.recurringOccurrence.create({
          data: {
            ruleId: rule.id,
            dueOn: dueDate,
            status: 'BOOKED',
            amount: amount.toFixed(2),
            transactionId: booked.transactionId,
            loanPaymentGroupId: booked.loanPaymentGroupId,
            processedAt: new Date(),
          },
        });
        await tx.recurringRule.update({
          where: { id: rule.id },
          data: { nextRunOn: nextRunDate, ...(shouldDeactivate ? { isActive: false } : {}) },
        });
        await this.audit.record(
          {
            actorId,
            entityType: 'recurring_occurrence',
            entityId: created.id,
            action: 'recurring_occurrence.book',
            after: { ruleId: rule.id, dueOn: dueOnIso, transactionId: booked.transactionId, loanPaymentGroupId: booked.loanPaymentGroupId },
          },
          tx,
        );
        return created;
      });
      return { id: occ.id, created: true, status: 'BOOKED', transactionId: booked.transactionId, inboxItemId: null };
    }

    // APPROVE_IN_INBOX mode
    const created = await this.prisma.$transaction(async (tx) => {
      const occ = await tx.recurringOccurrence.create({
        data: {
          ruleId: rule.id,
          dueOn: dueDate,
          status: 'PENDING',
          amount: rule.amount,
        },
      });
      const inbox = await tx.inboxItem.create({
        data: {
          type: 'RECURRING_DUE',
          entityType: 'RECURRING_OCCURRENCE',
          entityId: occ.id,
          payload: {
            ruleId: rule.id,
            ruleName: rule.name,
            dueOn: dueOnIso,
            amount: rule.amount.toFixed(2),
            currency: rule.currency,
            type: rule.type,
            accountId: rule.accountId,
            accountName: rule.account.name,
          },
        },
      });
      await tx.recurringOccurrence.update({
        where: { id: occ.id },
        data: { inboxItemId: inbox.id },
      });
      await tx.recurringRule.update({
        where: { id: rule.id },
        data: { nextRunOn: nextRunDate, ...(shouldDeactivate ? { isActive: false } : {}) },
      });
      await this.audit.record(
        {
          actorId,
          entityType: 'recurring_occurrence',
          entityId: occ.id,
          action: 'recurring_occurrence.queue',
          after: { ruleId: rule.id, dueOn: dueOnIso, inboxItemId: inbox.id },
        },
        tx,
      );
      return { occ, inbox };
    });

    await this.sendBillReminder(rule, dueOnIso, 0);
    return { id: created.occ.id, created: true, status: 'PENDING', transactionId: null, inboxItemId: created.inbox.id };
  }

  private async bookRulePayment(
    rule: RuleRow,
    occurredOnIso: string,
    amount: Decimal,
    actorId: string,
  ): Promise<{ transactionId: string | null; loanPaymentGroupId: string | null }> {
    if (rule.loanAccountId) {
      const principal = rule.principalAmount ? new Decimal(rule.principalAmount.toString()) : amount;
      const interest = rule.interestAmount ? new Decimal(rule.interestAmount.toString()) : new Decimal(0);
      const res = await this.loanPayments.record(
        rule.loanAccountId,
        {
          fromAccountId: rule.accountId,
          occurredOn: occurredOnIso,
          principalAmount: principal.toFixed(2),
          interestAmount: interest.toFixed(2),
          categoryId: rule.categoryId ?? undefined,
          description: rule.description ?? rule.name,
        },
        actorId,
      );
      return { transactionId: res.principalTransactionId ?? res.interestTransactionId, loanPaymentGroupId: res.loanPaymentGroupId };
    }

    const occurredOn = parseCalendarDate(occurredOnIso)!;
    return this.prisma.$transaction(async (tx) => {
      await this.access.lockAccounts(tx, [rule.accountId, rule.toAccountId]);
      const currency = rule.currency as CurrencyCode;
      let amountEur = amount;
      let exchangeRate: string | null = null;
      let exchangeRateDate: Date | null = null;
      let conversionMode: 'ECB' | null = null;

      if (currency !== 'EUR') {
        const quote = await this.rates.latest(currency, occurredOn, tx);
        if (!quote) {
          throw new BadRequestException({ error: 'ECB_RATE_UNAVAILABLE', message: 'No ECB rate is available on or before this date' });
        }
        const rate = new Decimal(quote.rate.toString());
        amountEur = eurAtRate(amount, rate);
        exchangeRate = rate.toString();
        exchangeRateDate = quote.rateDate;
        conversionMode = 'ECB';
      }

      const created = await tx.transaction.create({
        data: {
          type: rule.type,
          accountId: rule.accountId,
          toAccountId: rule.type === 'TRANSFER' ? rule.toAccountId : null,
          toAmount: rule.type === 'TRANSFER' ? amount.toFixed(2) : null,
          incomeSourceId: rule.type === 'INCOME' ? rule.incomeSourceId : null,
          paymentInstrumentId: rule.type === 'EXPENSE' ? rule.paymentInstrumentId : null,
          payerPersonId: rule.type === 'EXPENSE' ? rule.payerPersonId : null,
          amount: amount.toFixed(2),
          currency,
          exchangeRate,
          exchangeRateDate,
          conversionMode,
          amountEur: amountEur.toFixed(2),
          accountAmount: amount.toFixed(2),
          occurredOn,
          affectsBalance: true,
          description: rule.description ?? rule.name,
          categoryId: rule.type === 'TRANSFER' ? null : rule.categoryId,
          beneficiaryId: rule.beneficiaryId,
          createdBy: actorId,
        },
      });
      await this.audit.record(
        { actorId, entityType: 'transaction', entityId: created.id, action: 'transaction.create', after: transactionView(created) },
        tx,
      );
      return { transactionId: created.id, loanPaymentGroupId: null };
    });
  }

  private async sendBillReminder(rule: RuleRow, dueOnIso: string, _daysUntil: number): Promise<number> {
    if (!this.notifications) return 0;
    try {
      return await this.notifications.notify({
        kind: 'BILL_DUE',
        dedupeKey: `bill-due:${rule.id}:${dueOnIso}`,
        url: '/inbox',
        accountId: rule.accountId,
        params: {
          billName: rule.name,
          dueOn: dueOnIso,
          amount: `${rule.amount.toFixed(2)} ${rule.currency}`,
        },
      });
    } catch {
      return 0;
    }
  }
}
