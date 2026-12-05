import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountAccessService } from '../accounts/account-access.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { IncomeSourcesService } from '../accounts/income-sources.service.js';
import { PaymentInstrumentsService } from '../accounts/payment-instruments.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { type CurrencyCode, eurAtRate, MoneyError, parseMoney, round2 } from './money.js';
import {
  MAX_STATEMENT_CSV_BYTES,
  matchStatementRows,
  parseStatementCsv,
  type MatchCandidate,
  type StatementColumnMapping,
} from './statement-csv.js';
import type { CommitStatementDto, PreviewStatementDto } from './statement-import.dto.js';
import { findMatchingTransactionRule, normalizeIban, validateRuleRegex } from './transaction-rules.matcher.js';
import { TransactionRulesService } from './transaction-rules.service.js';
import { transactionView } from './transactions.service.js';

const DAY_MS = 86_400_000;
const MATCH_WINDOW_DAYS = 3;

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

function parseMappingOverride(raw: string | undefined): Partial<StatementColumnMapping> | undefined {
  if (!raw?.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestException({ error: 'INVALID_STATEMENT_MAPPING', message: 'Invalid column mapping' });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BadRequestException({ error: 'INVALID_STATEMENT_MAPPING', message: 'Invalid column mapping' });
  }
  const obj = parsed as Record<string, unknown>;
  const out: Partial<StatementColumnMapping> = {};
  if (obj.delimiter !== undefined) {
    if (obj.delimiter !== ',' && obj.delimiter !== ';' && obj.delimiter !== '\t') {
      throw new BadRequestException({ error: 'INVALID_STATEMENT_MAPPING', message: 'Invalid CSV delimiter' });
    }
    out.delimiter = obj.delimiter;
  }
  const colFields = [
    'dateColumn',
    'amountColumn',
    'debitColumn',
    'creditColumn',
    'feeColumn',
    'currencyColumn',
    'descriptionColumn',
    'counterpartyColumn',
    'ibanColumn',
    'balanceColumn',
    'stateColumn',
  ] as const;
  for (const field of colFields) {
    const value = obj[field];
    if (value === undefined) continue;
    if (value === null) {
      out[field] = undefined;
      continue;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 200) {
      throw new BadRequestException({ error: 'INVALID_STATEMENT_MAPPING', message: 'Invalid column index' });
    }
    out[field] = value;
  }
  return out;
}

@Injectable()
export class StatementImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccountAccessService,
    private readonly accounts: AccountsService,
    private readonly audit: AuditService,
    private readonly categories: CategoriesService,
    private readonly rates: ExchangeRatesService,
    private readonly incomeSources: IncomeSourcesService,
    private readonly paymentInstruments: PaymentInstrumentsService,
    private readonly rules: TransactionRulesService,
  ) {}

  async preview(
    accountId: string,
    file: { buffer?: Buffer; originalname?: string; size?: number } | undefined,
    dto: PreviewStatementDto,
    actorId: string,
  ) {
    if (!file?.buffer || file.buffer.length === 0) {
      throw new BadRequestException({ error: 'FILE_REQUIRED', message: 'Upload a CSV statement file' });
    }
    if (file.buffer.length > MAX_STATEMENT_CSV_BYTES) {
      throw new BadRequestException({ error: 'STATEMENT_TOO_LARGE', message: 'Statement CSV exceeds the 5 MB limit' });
    }
    const mapping = parseMappingOverride(dto.mapping);

    let parsed;
    try {
      parsed = parseStatementCsv(file.buffer, { preset: dto.preset, mapping });
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      if (code === 'STATEMENT_EMPTY') {
        throw new BadRequestException({ error: 'STATEMENT_EMPTY', message: 'The CSV file has no transaction rows' });
      }
      if (code === 'STATEMENT_AMOUNT_COLUMN_MISSING') {
        throw new BadRequestException({
          error: 'STATEMENT_AMOUNT_COLUMN_MISSING',
          message: 'Select an amount column or debit/credit columns',
        });
      }
      throw new BadRequestException({ error: 'INVALID_STATEMENT_CSV', message: 'Could not read this CSV file' });
    }

    return this.prisma.$transaction(async (db) => {
      const scope = await this.access.scope(actorId, db);
      this.access.requireWrite(scope, accountId);
      const account = await db.account.findFirst({
        where: { id: accountId, archivedAt: null },
        select: { id: true, name: true, currency: true, openingDate: true, defaultAffectsBalance: true },
      });
      if (!account) throw new NotFoundException();

      const validDates = parsed.rows.filter((r) => r.status === 'NEW').map((r) => r.occurredOn).sort();
      let candidates: MatchCandidate[] = [];
      if (validDates.length > 0) {
        const minDate = new Date(Date.parse(`${validDates[0]}T00:00:00Z`) - MATCH_WINDOW_DAYS * DAY_MS);
        const maxDate = new Date(Date.parse(`${validDates[validDates.length - 1]}T00:00:00Z`) + MATCH_WINDOW_DAYS * DAY_MS);
        const existing = await db.transaction.findMany({
          where: {
            deletedAt: null,
            occurredOn: { gte: minDate, lte: maxDate },
            OR: [{ accountId }, { toAccountId: accountId }],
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
            receiptId: true,
            merchant: { select: { name: true } },
          },
        });
        candidates = existing.map((tx) => ({
          id: tx.id,
          type: tx.type,
          accountId: tx.accountId,
          toAccountId: tx.toAccountId,
          accountAmount: tx.accountAmount.toFixed(2),
          toAmount: tx.toAmount ? tx.toAmount.toFixed(2) : null,
          occurredOn: isoDate(tx.occurredOn),
          description: tx.description,
          receiptId: tx.receiptId,
          merchantName: tx.merchant?.name ?? null,
        }));
      }

      const [matches, activeRules] = await Promise.all([
        Promise.resolve(matchStatementRows(parsed.rows, candidates, accountId, account.currency, MATCH_WINDOW_DAYS)),
        this.rules.activeRulesForAccount(accountId, db),
      ]);
      let matchedCount = 0;
      let newCount = 0;
      let currencyMismatchCount = 0;

      const rows = parsed.rows.map((row) => {
        const currencyMismatch = Boolean(row.currency && row.currency !== account.currency);
        if (currencyMismatch && row.status === 'NEW') currencyMismatchCount += 1;
        const match = matches.get(row.rowNumber) ?? null;
        const status = row.status === 'SKIPPED' ? 'SKIPPED' as const : match ? 'MATCHED' as const : 'NEW' as const;
        if (status === 'MATCHED') matchedCount += 1;
        else if (status === 'NEW' && !currencyMismatch) newCount += 1;

        const suggestedRule = status === 'NEW' && !currencyMismatch
          ? findMatchingTransactionRule(
              {
                accountId,
                type: row.type,
                counterparty: row.counterparty,
                description: row.description,
                iban: row.counterpartyIban,
              },
              activeRules,
            )
          : null;

        return {
          rowNumber: row.rowNumber,
          occurredOn: row.occurredOn,
          type: row.type,
          amount: row.amount,
          currency: row.currency ?? account.currency,
          currencyMismatch,
          counterparty: row.counterparty,
          counterpartyIban: row.counterpartyIban,
          description: row.description,
          balanceAfter: row.balanceAfter,
          status,
          skipReason: row.skipReason,
          match,
          suggestedRule,
        };
      });

      let closingBalance: {
        date: string;
        bankBalance: string;
        ledgerBalance: string;
        difference: string;
      } | null = null;
      const openingIso = isoDate(account.openingDate);
      if (parsed.closingBalance && parsed.closingBalance.date >= openingIso) {
        const closingDate = parseCalendarDate(parsed.closingBalance.date);
        if (closingDate) {
          const ledgerBalance = new Decimal(await this.accounts.balanceAt(accountId, db, closingDate));
          const bankBalance = new Decimal(parsed.closingBalance.balance);
          closingBalance = {
            date: parsed.closingBalance.date,
            bankBalance: bankBalance.toFixed(2),
            ledgerBalance: ledgerBalance.toFixed(2),
            difference: bankBalance.minus(ledgerBalance).toFixed(2),
          };
        }
      }

      return {
        account: {
          id: account.id,
          name: account.name,
          currency: account.currency,
          openingDate: openingIso,
          defaultAffectsBalance: account.defaultAffectsBalance,
        },
        detectedPreset: parsed.detectedPreset,
        delimiter: parsed.delimiter,
        headers: parsed.headers,
        mapping: parsed.mapping,
        summary: {
          totalRows: rows.length,
          newCount,
          matchedCount,
          skippedCount: parsed.skippedCount,
          currencyMismatchCount,
        },
        closingBalance,
        rows,
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async commit(accountId: string, dto: CommitStatementDto, actorId: string) {
    if (dto.rows.length === 0 && !dto.reconcileBalance) {
      throw new BadRequestException({ error: 'STATEMENT_NOTHING_TO_IMPORT', message: 'Select at least one row or closing balance' });
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.access.lockAccounts(tx, [accountId]);
        const scope = await this.access.scope(actorId, tx);
        this.access.requireWrite(scope, accountId);

        const account = await tx.account.findFirst({
          where: { id: accountId, archivedAt: null },
        });
        if (!account) throw new NotFoundException();

        const affectsBalance = dto.affectsBalance ?? account.defaultAffectsBalance;
        const accountCurrency = account.currency as CurrencyCode;
        const transactionIds: string[] = [];
        const createdRuleIds: string[] = [];
        const createdRuleKeys = new Set<string>();

        for (const row of dto.rows) {
          const occurredOn = parseCalendarDate(row.occurredOn);
          if (!occurredOn) throw new BadRequestException();
          const amount = parseMoney(row.amount);

          const categoryId = row.categoryId?.toLowerCase() ?? null;
          if (categoryId) await this.categories.requireActive(tx, categoryId);
          const incomeSourceId = await this.incomeSources.assignment(tx, row.type, accountId, row.incomeSourceId);
          const paymentInstrumentId = await this.paymentInstruments.assignment(tx, row.type, accountId, row.paymentInstrumentId);
          const payerPersonId = await this.paymentInstruments.payerAssignment(tx, row.type, row.payerPersonId);
          const beneficiaryId = row.beneficiaryId?.toLowerCase() ?? null;
          if (beneficiaryId && !(await tx.person.findFirst({ where: { id: beneficiaryId, isActive: true } }))) {
            throw new NotFoundException();
          }
          const eventId = row.eventId?.toLowerCase() ?? null;
          if (eventId && !(await tx.event.findFirst({ where: { id: eventId, deletedAt: null } }))) {
            throw new NotFoundException();
          }

          let amountEur: Decimal;
          let exchangeRate: string | null = null;
          let exchangeRateDate: Date | null = null;
          let conversionMode: 'ECB' | 'MANUAL' | null = null;

          if (accountCurrency === 'EUR') {
            amountEur = amount;
          } else if (row.amountEur) {
            amountEur = parseMoney(row.amountEur);
            conversionMode = 'MANUAL';
          } else {
            const quote = await this.rates.latest(accountCurrency, occurredOn, tx);
            if (!quote) {
              throw new BadRequestException({
                error: 'ECB_RATE_UNAVAILABLE',
                message: 'No ECB rate is available on or before this date',
              });
            }
            const rate = new Decimal(quote.rate.toString());
            amountEur = eurAtRate(amount, rate);
            exchangeRate = rate.toString();
            exchangeRateDate = quote.rateDate;
            conversionMode = 'ECB';
          }

          const created = await tx.transaction.create({
            data: {
              type: row.type,
              accountId,
              incomeSourceId,
              paymentInstrumentId,
              payerPersonId,
              amount: amount.toFixed(2),
              currency: accountCurrency,
              exchangeRate,
              exchangeRateDate,
              conversionMode,
              amountEur: amountEur.toFixed(2),
              accountAmount: amount.toFixed(2),
              occurredOn,
              affectsBalance,
              description: row.description?.trim() || null,
              categoryId,
              eventId,
              beneficiaryId,
              createdBy: actorId,
            },
          });
          transactionIds.push(created.id);
          await this.audit.record(
            { actorId, entityType: 'transaction', entityId: created.id, action: 'transaction.create', after: transactionView(created) },
            tx,
          );

          if (row.rememberRule && (categoryId || incomeSourceId || beneficiaryId || eventId)) {
            const matchMode = row.rememberRule.matchMode ?? 'CONTAINS';
            const rawPattern = row.rememberRule.pattern.trim();
            if (rawPattern) {
              if (matchMode === 'REGEX') {
                const check = validateRuleRegex(rawPattern);
                if (!check.ok) {
                  throw new BadRequestException({ error: check.reason, message: 'Invalid or unsafe regular expression' });
                }
              }
              const pattern = row.rememberRule.field === 'IBAN' ? normalizeIban(rawPattern) : rawPattern;
              const ruleAccountId = row.rememberRule.accountScoped ? accountId : null;
              const dedupeKey = `${ruleAccountId ?? '*'}|${row.type}|${row.rememberRule.field}|${matchMode}|${pattern.toLowerCase()}`;
              if (!createdRuleKeys.has(dedupeKey)) {
                createdRuleKeys.add(dedupeKey);
                const ruleName = (row.rememberRule.name?.trim() || pattern).slice(0, 120);
                const createdRule = await tx.transactionRule.create({
                  data: {
                    name: ruleName,
                    priority: 100,
                    isActive: true,
                    accountId: ruleAccountId,
                    transactionType: row.type,
                    field: row.rememberRule.field,
                    matchMode,
                    pattern,
                    categoryId,
                    incomeSourceId,
                    beneficiaryId,
                    eventId,
                    createdBy: actorId,
                  },
                });
                createdRuleIds.push(createdRule.id);
                await this.audit.record(
                  {
                    actorId,
                    entityType: 'transaction_rule',
                    entityId: createdRule.id,
                    action: 'transaction_rule.create',
                    after: { id: createdRule.id, name: createdRule.name, field: createdRule.field, matchMode, pattern, categoryId },
                  },
                  tx,
                );
              }
            }
          }
        }

        let adjustmentId: string | null = null;
        if (dto.reconcileBalance) {
          const recDate = parseCalendarDate(dto.reconcileBalance.date);
          if (!recDate) throw new BadRequestException();
          if (recDate < account.openingDate) {
            throw new BadRequestException({
              error: 'BALANCE_DATE_BEFORE_OPENING',
              message: 'Balance date cannot be before the account opening date',
            });
          }
          const ledgerBalance = new Decimal(await this.accounts.balanceAt(accountId, tx, recDate));
          const bankBalance = round2(new Decimal(dto.reconcileBalance.bankBalance.replace(',', '.')));
          const difference = bankBalance.minus(ledgerBalance);
          if (!difference.isZero()) {
            const adjustment = await tx.balanceAdjustment.create({
              data: {
                accountId,
                occurredOn: recDate,
                createdBy: actorId,
                bankBalance: bankBalance.toFixed(2),
                ledgerBalance: ledgerBalance.toFixed(2),
                amount: difference.toFixed(2),
              },
            });
            adjustmentId = adjustment.id;
            await this.audit.record(
              {
                actorId,
                entityType: 'balance_adjustment',
                entityId: adjustment.id,
                action: 'account.reconcile',
                after: {
                  accountId,
                  occurredOn: dto.reconcileBalance.date,
                  bankBalance: bankBalance.toFixed(2),
                  ledgerBalance: ledgerBalance.toFixed(2),
                  amount: difference.toFixed(2),
                },
              },
              tx,
            );
          }
        }

        const balance = await this.accounts.balanceAt(accountId, tx);
        const result = {
          id: accountId,
          importedCount: transactionIds.length,
          transactionIds,
          createdRuleIds,
          adjustmentId,
          affectsBalance,
          balance,
        };
        await this.audit.record(
          { actorId, entityType: 'account', entityId: accountId, action: 'statement_import.commit', after: result },
          tx,
        );
        return result;
      });
    } catch (e) {
      if (e instanceof MoneyError) throw new BadRequestException();
      throw e;
    }
  }
}
