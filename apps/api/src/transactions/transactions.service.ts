import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountAccessService, fullyReadableTransactions, type AccountScope } from '../accounts/account-access.service.js';
import { IncomeSourcesService } from '../accounts/income-sources.service.js';
import { PaymentInstrumentsService } from '../accounts/payment-instruments.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { eventAssignmentView, eventReference, EventsService } from '../events/events.service.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { ReceiptStatus, TransactionType } from '../generated/prisma/enums.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { TagsService } from '../tags/tags.service.js';
import { computeAmounts, type CurrencyCode, eurAtRate, MoneyError, parseMoney, parseRate, round2, toMoneyString } from './money.js';
import type { CreateTransactionTemplateDto, ExchangeRateQueryDto, TransactionInputDto, TransactionQueryDto, UpdateTransactionDto } from './transactions.dto.js';

type Row = Prisma.TransactionGetPayload<object> & {
  paymentInstrument?: { label: string } | null;
  payer?: { name: string } | null;
  receipt?: { status: ReceiptStatus } | null;
};
const transactionInclude = {
  ...eventReference, account: { select: { currency: true, name: true } },
  toAccount: { select: { currency: true, name: true } },
  paymentInstrument: { select: { label: true } },
  payer: { select: { name: true } },
  receipt: { select: { status: true } },
} as const;
type RowWithEvent = Prisma.TransactionGetPayload<{ include: typeof transactionInclude }>;

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

export const transactionView = (t: Row) => ({
  id: t.id,
  affectsBalance: t.affectsBalance,
  type: t.type,
  accountId: t.accountId,
  incomeSourceId: t.incomeSourceId,
  paymentInstrumentId: t.paymentInstrumentId,
  paymentInstrumentLabel: t.paymentInstrument?.label ?? null,
  payerPersonId: t.payerPersonId,
  payerName: t.payer?.name ?? null,
  toAccountId: t.toAccountId,
  amount: toMoneyString(t.amount),
  currency: t.currency,
  exchangeRate: t.exchangeRate ? t.exchangeRate.toString() : null,
  exchangeRateDate: t.exchangeRateDate ? isoDate(t.exchangeRateDate) : null,
  estimatedRate: t.exchangeRateDate !== null && t.exchangeRateDate < t.occurredOn,
  conversionMode: t.conversionMode,
  amountEur: toMoneyString(t.amountEur),
  accountAmount: toMoneyString(t.accountAmount),
  toAmount: t.toAmount ? toMoneyString(t.toAmount) : null,
  occurredOn: isoDate(t.occurredOn),
  description: t.description,
  categoryId: t.categoryId,
  eventId: t.eventId,
  receiptId: t.receiptId,
  receiptStatus: t.receipt?.status ?? null,
  beneficiaryId: t.beneficiaryId,
  createdBy: t.createdBy,
  deleted: t.deletedAt !== null,
  createdAt: t.createdAt.toISOString(),
  updatedAt: t.updatedAt.toISOString(),
});

@Injectable()
export class TransactionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccountAccessService,
    private readonly rates: ExchangeRatesService,
    private readonly categories: CategoriesService,
    private readonly events: EventsService,
    private readonly tags: TagsService,
    private readonly incomeSources: IncomeSourcesService,
    private readonly paymentInstruments: PaymentInstrumentsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async templates(actorId: string) {
    const scope = await this.access.scope(actorId);
    return this.prisma.transactionTemplate.findMany({
      where: { accountId: { in: scope.write }, account: { archivedAt: null } }, orderBy: { name: 'asc' },
    });
  }

  async createTemplate(dto: CreateTransactionTemplateDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const name = dto.name.trim();
        if (!name) throw new BadRequestException();
        const accountId = dto.accountId.toLowerCase();
        await this.access.lockAccounts(tx, [accountId]);
        this.access.requireWrite(await this.access.scope(actorId, tx), accountId);
        if (!(await tx.account.findFirst({ where: { id: accountId, archivedAt: null } }))) throw new NotFoundException();
        const incomeSourceId = await this.incomeSources.assignment(tx, dto.type, accountId, dto.incomeSourceId);
        const paymentInstrumentId = await this.paymentInstruments.assignment(tx, dto.type, accountId, dto.paymentInstrumentId);
        const payerPersonId = await this.paymentInstruments.payerAssignment(tx, dto.type, dto.payerPersonId);
        if (dto.categoryId) await this.categories.requireActive(tx, dto.categoryId);
        if (dto.beneficiaryId && !(await tx.person.findFirst({ where: { id: dto.beneficiaryId, isActive: true } }))) {
          throw new BadRequestException('INVALID_BENEFICIARY');
        }
        const after = await tx.transactionTemplate.create({
          data: {
            name, type: dto.type, accountId, incomeSourceId, paymentInstrumentId, payerPersonId, categoryId: dto.categoryId,
            beneficiaryId: dto.beneficiaryId, description: dto.description?.trim() || null,
          },
        });
        await this.audit.record({ actorId, entityType: 'transaction_template', entityId: after.id, action: 'transaction_template.create', after }, tx);
        return after;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('TEMPLATE_NAME_EXISTS');
      throw error;
    }
  }

  async deleteTemplate(id: string, actorId: string) {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.transactionTemplate.findUnique({ where: { id } });
      if (!before) throw new NotFoundException();
      await this.access.lockAccounts(tx, [before.accountId]);
      this.access.requireWrite(await this.access.scope(actorId, tx), before.accountId);
      await tx.transactionTemplate.delete({ where: { id } });
      await this.audit.record({ actorId, entityType: 'transaction_template', entityId: id, action: 'transaction_template.delete', before }, tx);
    });
  }

  private where(q: TransactionQueryDto, scope: AccountScope) {
    this.access.requireRead(scope, q.accountId);
    const from = q.from ? parseCalendarDate(q.from) : null;
    const to = q.to ? parseCalendarDate(q.to) : null;
    if ((q.from && !from) || (q.to && !to)) throw new BadRequestException();
    const where: Prisma.TransactionWhereInput = {
      ...(q.includeDeleted ? {} : { deletedAt: null }),
      ...(q.type ? { type: q.type } : {}),
      ...(q.source === 'RECEIPT' ? { receiptId: { not: null } } : q.source === 'MANUAL' ? { receiptId: null } : {}),
      ...(q.balanceImpact ? { affectsBalance: q.balanceImpact === 'CHANGED' } : {}),
      ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      AND: [
        { OR: [{ accountId: { in: scope.read } }, { toAccountId: { in: scope.read } }] },
        ...(q.accountId ? [{ OR: [{ accountId: q.accountId }, { toAccountId: q.accountId }] }] : []),
      ],
      ...(from || to
        ? {
            occurredOn: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {}),
    };
    return where;
  }

  private visible(row: RowWithEvent, scope: AccountScope, tags: unknown[] = []) {
    const source = scope.read.includes(row.accountId);
    const destination = row.toAccountId && scope.read.includes(row.toAccountId);
    if (!source && !destination) throw new NotFoundException();
    if (row.type !== 'TRANSFER' || (source && destination)) {
      return { ...transactionView(row), ...eventAssignmentView(row), tags, canEdit: scope.write.includes(row.accountId) };
    }
    const side = source ? row.account : row.toAccount!;
    return {
      id: row.id, type: 'TRANSFER' as const, occurredOn: isoDate(row.occurredOn),
      accountId: source ? row.accountId : row.toAccountId!,
      accountName: side.name,
      amount: toMoneyString(source ? row.accountAmount : row.toAmount!),
      currency: side.currency, direction: source ? 'OUT' : 'IN',
      counterparty: 'PRIVATE_ACCOUNT', redacted: true as const,
      affectsBalance: row.affectsBalance, deleted: row.deletedAt !== null, canDelete: source && scope.write.includes(row.accountId),
    };
  }

  async list(q: TransactionQueryDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);
      const where = this.where(q, scope);
      const [rows, total] = await Promise.all([
        db.transaction.findMany({
          where, include: transactionInclude,
          orderBy: [{ occurredOn: q.order ?? 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        }),
        db.transaction.count({ where }),
      ]);
      const tags = await this.tags.forTargets(db, 'TRANSACTION', rows.map(({ id }) => id));
      return { page: q.page, pageSize: q.pageSize, total, items: rows.map((row) => this.visible(row, scope, tags.get(row.id))) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async get(id: string, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const row = await db.transaction.findUnique({ where: { id }, include: transactionInclude });
      if (!row) throw new NotFoundException();
      return this.withTags(row, await this.access.scope(actorId, db), db);
    }, { isolationLevel: 'RepeatableRead' });
  }

  async export(q: TransactionQueryDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);
      const rows = await db.transaction.findMany({
        where: this.where(q, scope), include: transactionInclude,
        orderBy: [{ occurredOn: q.order ?? 'desc' }, { id: 'desc' }],
      });
      const cells = [['id', 'date', 'type', 'direction', 'account', 'amount', 'currency', 'counterparty', 'received', 'received_currency', 'description']];
      for (const row of rows) {
        const view = this.visible(row, scope);
        if ('redacted' in view) {
          cells.push([view.id, view.occurredOn, view.type, view.direction!, view.accountName!, view.amount, view.currency, 'Private account', '', '', '']);
        } else {
          cells.push([view.id, view.occurredOn, view.type, '', row.account.name, view.amount, view.currency,
            row.toAccount?.name ?? '', view.toAmount ?? '', row.toAccount?.currency ?? '', view.description ?? '']);
        }
      }
      return cells;
    }, { isolationLevel: 'RepeatableRead' });
  }

  async quoteEcbRate(query: ExchangeRateQueryDto, actorId: string) {
    const date = parseCalendarDate(query.date);
    if (!date) throw new BadRequestException();
    const before = query.transactionId ? await this.prisma.transaction.findUnique({ where: { id: query.transactionId, deletedAt: null } }) : null;
    if (query.transactionId && !before) throw new NotFoundException();
    if (before && !(await this.prisma.transaction.count({
      where: { id: before.id, ...fullyReadableTransactions((await this.access.scope(actorId)).read) },
    }))) throw new NotFoundException();
    try {
      const quote = await this.ecbRate(this.prisma, query.currency, date, before);
      return {
        currency: query.currency,
        rate: quote.rate.toString(),
        rateDate: isoDate(quote.rateDate),
        source: quote.source,
        estimated: quote.rateDate < date,
        amountEur: query.amount ? eurAtRate(parseMoney(query.amount), quote.rate).toFixed(2) : null,
      };
    } catch (error) {
      throw this.translate(error);
    }
  }

  async create(type: TransactionType, dto: TransactionInputDto, actorId: string, idempotencyKey?: string) {
    if (idempotencyKey) {
      const existing = await this.prisma.transaction.findUnique({
        where: { createdBy_idempotencyKey: { createdBy: actorId, idempotencyKey } },
        include: transactionInclude,
      });
      if (existing) return this.get(existing.id, actorId);
    }
    try {
      const { result, expense } = await this.prisma.$transaction(async (tx) => {
        const payment = await this.transactionPayment(tx, dto, actorId);
        const data = await this.build(tx, type, payment.dto, true);
        const row = await tx.transaction.create({
          data: { ...data, createdBy: actorId, idempotencyKey: idempotencyKey ?? null }, include: transactionInclude,
        });
        const view = transactionView(row);
        const { tags } = await this.tags.replace(tx, 'TRANSACTION', row.id, dto.tagIds, actorId);
        await this.audit.record({ actorId, entityType: 'transaction', entityId: row.id, action: 'transaction.create', after: view }, tx);
        return {
          result: this.visible(row, payment.scope, tags),
          expense: row.type === 'EXPENSE'
            ? { categoryId: row.categoryId, occurredOn: row.occurredOn, accountId: row.accountId }
            : null,
        };
      });
      if (expense) void this.notifications?.checkBudgetThresholds(expense);
      return result;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && idempotencyKey) {
        // Two identical requests raced: the loser returns the winner's transaction.
        const existing = await this.prisma.transaction.findUnique({
          where: { createdBy_idempotencyKey: { createdBy: actorId, idempotencyKey } },
          include: transactionInclude,
        });
        if (existing) return this.get(existing.id, actorId);
      }
      throw this.translate(e);
    }
  }

  async update(id: string, dto: UpdateTransactionDto, actorId: string) {
    try {
      const { result, expense } = await this.prisma.$transaction(async (tx) => {
        const before = await tx.transaction.findUnique({ where: { id } });
        if (!before || before.deletedAt) throw new NotFoundException();
        const payment = await this.transactionPayment(tx, dto, actorId, before);
        if (before.updatedAt.getTime() !== Date.parse(dto.updatedAt)) throw new ConflictException();
        if (before.receiptId) {
          throw new ConflictException({ error: 'RECEIPT_TRANSACTION', message: 'Edit the transaction through its receipt' });
        }
        // An archived account may keep its history, but cannot receive a changed booking either.
        const accountsChanged = before.accountId !== payment.dto.accountId || before.toAccountId !== (payment.dto.toAccountId ?? null);
        const data = await this.build(tx, before.type, payment.dto, accountsChanged, before);
        const row = await tx.transaction.update({
          where: { id, updatedAt: before.updatedAt, deletedAt: null },
          data: { ...data, updatedAt: new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)) },
          include: transactionInclude,
        });
        const view = transactionView(row);
        const { tags } = await this.tags.replace(tx, 'TRANSACTION', row.id, dto.tagIds, actorId);
        await this.audit.record(
          { actorId, entityType: 'transaction', entityId: id, action: 'transaction.update', before: transactionView(before), after: view },
          tx,
        );
        return {
          result: this.visible(row, payment.scope, tags),
          expense: row.type === 'EXPENSE'
            ? { categoryId: row.categoryId, occurredOn: row.occurredOn, accountId: row.accountId }
            : null,
        };
      });
      if (expense) void this.notifications?.checkBudgetThresholds(expense);
      return result;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') throw new ConflictException();
      throw this.translate(e);
    }
  }

  /** Soft delete only. The row stays, the audit log keeps the history (plan section 9). */
  async remove(id: string, actorId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.transaction.findUnique({ where: { id } });
      if (!before || before.deletedAt) throw new NotFoundException();
      await this.access.lockAccounts(tx, [before.accountId, before.toAccountId]);
      this.access.requireWrite(await this.access.scope(actorId, tx), before.accountId);
      await tx.transaction.update({ where: { id, updatedAt: before.updatedAt, deletedAt: null }, data: { deletedAt: new Date() } });
      await this.audit.record({ actorId, entityType: 'transaction', entityId: id, action: 'transaction.delete', before: transactionView(before) }, tx);
    });
  }

  private translate(e: unknown): unknown {
    if (e instanceof MoneyError) return new BadRequestException();
    return e;
  }

  private async withTags(row: RowWithEvent, scope: AccountScope, db: Prisma.TransactionClient = this.prisma) {
    const tags = await this.tags.forTargets(db, 'TRANSACTION', [row.id]);
    return this.visible(row, scope, tags.get(row.id));
  }

  private async transactionPayment<T extends TransactionInputDto>(
    tx: Prisma.TransactionClient, dto: T, actorId: string, before?: Row,
  ) {
    const target = dto.toAccountId ? this.access.destinationId(dto.toAccountId, actorId, await this.access.scope(actorId, tx)) : undefined;
    await this.access.lockAccounts(tx, [before?.accountId, before?.toAccountId, dto.accountId.toLowerCase(), target]);
    const scope = await this.access.scope(actorId, tx);
    this.access.requireWrite(scope, before?.accountId);
    this.access.requireWrite(scope, dto.accountId);
    const toAccountId = dto.toAccountId && this.access.destinationId(dto.toAccountId, actorId, scope);
    return { dto: Object.assign({}, dto, { accountId: dto.accountId.toLowerCase(), toAccountId }), scope };
  }

  private async ecbRate(db: Prisma.TransactionClient, currency: CurrencyCode, date: Date, before?: Row | null) {
    if (currency === 'EUR') throw new BadRequestException();
    if (before?.conversionMode === 'ECB' && before.currency === currency && before.occurredOn.getTime() === date.getTime()
      && before.exchangeRate && before.exchangeRateDate) {
      return { rate: new Decimal(before.exchangeRate.toString()), rateDate: before.exchangeRateDate, source: 'ECB' as const };
    }
    const quote = await this.rates.latest(currency, date, db);
    if (!quote) {
      throw new BadRequestException({ error: 'ECB_RATE_UNAVAILABLE', message: 'No ECB rate is available on or before this date' });
    }
    return { rate: new Decimal(quote.rate.toString()), rateDate: quote.rateDate, source: quote.source };
  }

  /** Validates the input and works out every stored amount. Throws 400 / 404, never stores a guess. */
  private async build(
    tx: Prisma.TransactionClient,
    type: TransactionType,
    dto: TransactionInputDto,
    accountsChanged: boolean,
    before?: Row,
  ): Promise<Prisma.TransactionUncheckedCreateWithoutCreatorInput> {
    const occurredOn = parseCalendarDate(dto.occurredOn);
    if (!occurredOn) throw new BadRequestException();
    const isTransfer = type === 'TRANSFER';
    if (isTransfer !== Boolean(dto.toAccountId)) throw new BadRequestException();
    if (isTransfer && (dto.categoryId || dto.beneficiaryId)) throw new BadRequestException();
    if (!isTransfer && dto.toAmount) throw new BadRequestException();
    if (isTransfer && dto.toAccountId === dto.accountId) throw new BadRequestException();

    const account = await tx.account.findUnique({ where: { id: dto.accountId } });
    if (!account || (accountsChanged && account.archivedAt)) throw new NotFoundException();
    const toAccount = dto.toAccountId ? await tx.account.findUnique({ where: { id: dto.toAccountId } }) : null;
    if (dto.toAccountId && (!toAccount || (accountsChanged && toAccount.archivedAt))) throw new NotFoundException();

    const categoryId = dto.categoryId?.toLowerCase() ?? null;
    const incomeSourceId = await this.incomeSources.assignment(tx, type, account.id, dto.incomeSourceId, before);
    const paymentInstrumentId = await this.paymentInstruments.assignment(tx, type, account.id, dto.paymentInstrumentId, before);
    const payerPersonId = await this.paymentInstruments.payerAssignment(tx, type, dto.payerPersonId, before);
    if (categoryId && categoryId !== before?.categoryId) await this.categories.requireActive(tx, categoryId);
    const eventId = dto.eventId === undefined ? before?.eventId ?? null : dto.eventId?.toLowerCase() ?? null;
    if (eventId && dto.eventId !== undefined) await this.events.requireActive(tx, eventId);
    if (dto.beneficiaryId && !(await tx.person.findFirst({ where: { id: dto.beneficiaryId, isActive: true } }))) throw new NotFoundException();

    const amount = parseMoney(dto.amount);
    const currency = dto.currency as CurrencyCode;
    if (dto.conversionMode === 'ECB' && (dto.exchangeRate || dto.amountEur)) throw new BadRequestException();
    const quote = dto.conversionMode === 'ECB' ? await this.ecbRate(tx, currency, occurredOn, before) : null;
    if (dto.expectedRateDate && (!quote || dto.expectedRateDate !== isoDate(quote.rateDate))) {
      throw new ConflictException({ error: 'ECB_RATE_CHANGED', message: 'The selected ECB rate has changed' });
    }
    const rate = quote?.rate ?? (dto.exchangeRate ? parseRate(dto.exchangeRate) : null);
    const explicitEur = quote ? eurAtRate(amount, quote.rate) : dto.amountEur ? parseMoney(dto.amountEur) : null;
    const chargedAmount = dto.accountAmount ? parseMoney(dto.accountAmount) : null;
    const accountCurrency = account.currency as CurrencyCode;

    let toAmount: Decimal | null = null;
    let amounts;
    if (isTransfer) {
      // A transfer is stated in the source account's currency.
      if (currency !== accountCurrency) throw new BadRequestException();
      const targetCurrency = toAccount!.currency as CurrencyCode;
      if (targetCurrency === currency) {
        toAmount = dto.toAmount ? parseMoney(dto.toAmount) : amount;
      } else {
        if (!dto.toAmount) throw new BadRequestException('RECEIVED_AMOUNT_REQUIRED');
        toAmount = parseMoney(dto.toAmount);
      }
      // Without an explicit reporting value, an EUR destination supplies that value.
      const eurFromTarget = currency !== 'EUR' && targetCurrency === 'EUR' ? toAmount : null;
      amounts = computeAmounts({ amount, currency, accountCurrency, exchangeRate: rate, amountEur: explicitEur ?? eurFromTarget });
    } else {
      amounts = computeAmounts({ amount, currency, accountCurrency, exchangeRate: rate, accountAmount: chargedAmount, amountEur: explicitEur });
    }

    const foreign = currency !== 'EUR';
    const conversionMode = foreign ? (dto.conversionMode ?? (dto.amountEur ? 'MANUAL' : 'BANK')) : null;

    return {
      type,
      accountId: dto.accountId,
      incomeSourceId,
      paymentInstrumentId,
      payerPersonId,
      toAccountId: dto.toAccountId ?? null,
      amount: amounts.amount.toFixed(2),
      currency,
      exchangeRate: amounts.exchangeRate ? amounts.exchangeRate.toString() : null,
      exchangeRateDate: quote?.rateDate ?? null,
      conversionMode,
      amountEur: amounts.amountEur.toFixed(2),
      accountAmount: amounts.accountAmount.toFixed(2),
      toAmount: toAmount ? round2(toAmount).toFixed(2) : null,
      occurredOn,
      affectsBalance: dto.affectsBalance ?? before?.affectsBalance ?? account.defaultAffectsBalance,
      description: dto.description?.trim() ?? null,
      categoryId,
      eventId,
      beneficiaryId: dto.beneficiaryId ?? null,
    };
  }
}
