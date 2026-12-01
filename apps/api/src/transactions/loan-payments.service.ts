import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { randomUUID } from 'node:crypto';
import { AccountAccessService } from '../accounts/account-access.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { type CurrencyCode, eurAtRate, round2 } from './money.js';
import type { RecordLoanPaymentDto } from './loan-payments.dto.js';
import { transactionView } from './transactions.service.js';

const SOURCE_TYPES = new Set(['BANK', 'CASH', 'SAVINGS']);

function parseNonNegative(raw: string | undefined): Decimal {
  if (!raw) return new Decimal(0);
  const value = round2(new Decimal(raw.replace(',', '.')));
  if (value.isNegative()) throw new BadRequestException({ error: 'INVALID_LOAN_PAYMENT_AMOUNT', message: 'Amounts cannot be negative' });
  return value;
}

@Injectable()
export class LoanPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly accounts: AccountsService,
    private readonly audit: AuditService,
    private readonly categories: CategoriesService,
    private readonly rates: ExchangeRatesService,
  ) {}

  async record(loanAccountId: string, dto: RecordLoanPaymentDto, actorId: string) {
    const fromAccountId = dto.fromAccountId.toLowerCase();
    if (fromAccountId === loanAccountId) {
      throw new BadRequestException({ error: 'INVALID_LOAN_PAYMENT_SOURCE', message: 'Choose a different paying account' });
    }
    const occurredOn = parseCalendarDate(dto.occurredOn);
    if (!occurredOn) throw new BadRequestException();

    const principal = parseNonNegative(dto.principalAmount);
    const interest = parseNonNegative(dto.interestAmount);
    if (principal.plus(interest).isZero()) {
      throw new BadRequestException({
        error: 'INVALID_LOAN_PAYMENT_AMOUNT',
        message: 'Enter a positive principal or interest amount',
      });
    }

    return this.prisma.$transaction(async (tx) => {
      await this.access.lockAccounts(tx, [fromAccountId, loanAccountId]);
      const scope = await this.access.scope(actorId, tx);
      this.access.requireWrite(scope, loanAccountId);
      this.access.requireWrite(scope, fromAccountId);

      const [loanAccount, sourceAccount] = await Promise.all([
        tx.account.findFirst({ where: { id: loanAccountId, archivedAt: null } }),
        tx.account.findFirst({ where: { id: fromAccountId, archivedAt: null } }),
      ]);
      if (!loanAccount || !sourceAccount) throw new NotFoundException();
      if (loanAccount.type !== 'LOAN') {
        throw new BadRequestException({ error: 'LOAN_ACCOUNT_REQUIRED', message: 'Loan payments require a loan account' });
      }
      if (!SOURCE_TYPES.has(sourceAccount.type)) {
        throw new BadRequestException({
          error: 'INVALID_LOAN_PAYMENT_SOURCE',
          message: 'Pay a loan from a bank, cash, or savings account',
        });
      }
      if (loanAccount.currency !== sourceAccount.currency) {
        throw new BadRequestException({
          error: 'LOAN_PAYMENT_CURRENCY_MISMATCH',
          message: 'Choose a paying account in the same currency as the loan',
        });
      }

      const categoryId = dto.categoryId?.toLowerCase() ?? null;
      if (categoryId) {
        if (interest.isZero()) {
          throw new BadRequestException({
            error: 'INVALID_LOAN_PAYMENT_AMOUNT',
            message: 'Category applies only when an interest or fee amount is entered',
          });
        }
        await this.categories.requireActive(tx, categoryId);
      }

      const currency = loanAccount.currency as CurrencyCode;
      let rate: Decimal | null = null;
      let exchangeRateDate: Date | null = null;
      if (currency !== 'EUR') {
        const quote = await this.rates.latest(currency, occurredOn, tx);
        if (!quote) {
          throw new BadRequestException({
            error: 'ECB_RATE_UNAVAILABLE',
            message: 'No ECB rate is available on or before this date',
          });
        }
        rate = new Decimal(quote.rate.toString());
        exchangeRateDate = quote.rateDate;
      }

      const toEur = (amount: Decimal): string => (currency === 'EUR' ? amount.toFixed(2) : eurAtRate(amount, rate!).toFixed(2));
      const exchangeRate = rate ? rate.toString() : null;
      const conversionMode = currency === 'EUR' ? null : ('ECB' as const);
      const affectsBalance = dto.affectsBalance ?? sourceAccount.defaultAffectsBalance;
      const baseNote = dto.description?.trim() || `${loanAccount.name}`;
      const loanPaymentGroupId = randomUUID();

      let principalTransactionId: string | null = null;
      if (principal.gt(0)) {
        const transfer = await tx.transaction.create({
          data: {
            type: 'TRANSFER',
            accountId: fromAccountId,
            toAccountId: loanAccountId,
            amount: principal.toFixed(2),
            currency,
            exchangeRate,
            exchangeRateDate,
            conversionMode,
            amountEur: toEur(principal),
            accountAmount: principal.toFixed(2),
            toAmount: principal.toFixed(2),
            occurredOn,
            affectsBalance,
            description: baseNote.slice(0, 500),
            loanPaymentGroupId,
            createdBy: actorId,
          },
        });
        principalTransactionId = transfer.id;
        await this.audit.record(
          { actorId, entityType: 'transaction', entityId: transfer.id, action: 'transaction.create', after: transactionView(transfer) },
          tx,
        );
      }

      let interestTransactionId: string | null = null;
      if (interest.gt(0)) {
        const expense = await tx.transaction.create({
          data: {
            type: 'EXPENSE',
            accountId: fromAccountId,
            amount: interest.toFixed(2),
            currency,
            exchangeRate,
            exchangeRateDate,
            conversionMode,
            amountEur: toEur(interest),
            accountAmount: interest.toFixed(2),
            occurredOn,
            affectsBalance,
            categoryId,
            description: `${baseNote} (interest)`.slice(0, 500),
            loanPaymentGroupId,
            createdBy: actorId,
          },
        });
        interestTransactionId = expense.id;
        await this.audit.record(
          { actorId, entityType: 'transaction', entityId: expense.id, action: 'transaction.create', after: transactionView(expense) },
          tx,
        );
      }

      const [loanBalance, sourceBalance] = await Promise.all([
        this.accounts.balanceAt(loanAccountId, tx),
        this.accounts.balanceAt(fromAccountId, tx),
      ]);
      const result = {
        id: loanAccountId,
        loanPaymentGroupId,
        principalTransactionId,
        interestTransactionId,
        principalAmount: principal.toFixed(2),
        interestAmount: interest.toFixed(2),
        loanBalance,
        sourceBalance,
      };
      await this.audit.record(
        { actorId, entityType: 'account', entityId: loanAccountId, action: 'loan_payment.create', after: result },
        tx,
      );
      return result;
    });
  }
}
