import { AccountAccessService, readableReceipts } from '../accounts/account-access.service.js';
import { BadRequestException, Injectable } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { BudgetsService } from '../budgets/budgets.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { Currency } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.module.js';
import { effectiveLineTotal, normalizedPriceObservation, priceLineFields } from '../receipts/price-observation.js';
import { round2, toMoneyString } from '../transactions/money.js';
import {
  computeFinancialHealth,
  computeShopBasket,
  computeYoyAndVolumePrice,
  type AnalyticsBasketObservation,
  type AnalyticsMonthCashFlow,
  type AnalyticsProductPeriodRow,
  type AnalyticsReport,
  type AnalyticsYoyCategoryInput,
} from './analytics-query.js';
import {
  computeInflationReport,
  type InflationObservation,
  type InflationReport,
} from './inflation-query.js';
import {
  computePredictionsReport,
  type PredictionBudgetInput,
  type PredictionLoanObligation,
  type PredictionsReport,
  type PredictionTxRow,
} from './predictions-query.js';
import {
  accountBalancesAtDates,
  summarizeNetWorthPoint,
  type CurrencyRateEntry,
  type NetWorthAccountMeta,
  type NetWorthReport,
} from './net-worth-query.js';
import { comparisonAmounts, reportRows } from './report-query.js';
import { compareAmounts } from './comparison.js';
import {
  bratislavaToday,
  comparisonPeriods,
  inflationWindows,
  monthPeriod,
  netWorthMonths,
  reportFilters,
  shiftMonth,
  type AnalyticsQueryDto,
  type ComparisonQueryDto,
  type ComparisonResponse,
  type DashboardQueryDto,
  type InflationQueryDto,
  type NetWorthQueryDto,
  type PredictionsQueryDto,
  type ReportFilters,
  type ReportQueryDto,
} from './reporting.dto.js';

export interface ExpenseRow {
  id: string | null;
  nameEn: string | null;
  nameSk: string | null;
  expenseEur: string;
  incomeEur?: string;
}

export interface MonthRow {
  month: string;
  incomeEur: string;
  expenseEur: string;
}

@Injectable()
export class ReportingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly access: AccountAccessService,
    private readonly rates: ExchangeRatesService,
    private readonly categories: CategoriesService,
    private readonly budgets: BudgetsService,
  ) {}

  private async aggregate(
    filters: ReportFilters,
    read: string[],
    db: Prisma.TransactionClient,
  ) {
    const breakdowns = {
      category: [] as ExpenseRow[],
      merchant: [] as ExpenseRow[],
      person: [] as ExpenseRow[],
      event: [] as ExpenseRow[],
      monthly: [] as MonthRow[],
      balanceImpact: [] as ExpenseRow[],
    };
    const totals = { incomeEur: '0.00', expenseEur: '0.00' };

    for (const row of await reportRows(db, filters, read)) {
      const expenseEur = row.expenseEur ?? '0.00';
      if (row.dimension === 'total') {
        totals.incomeEur = row.incomeEur;
        totals.expenseEur = expenseEur;
      } else if (row.dimension === 'monthly') {
        breakdowns.monthly.push({
          month: row.month!,
          incomeEur: row.incomeEur,
          expenseEur,
        });
      } else {
        breakdowns[row.dimension].push({
          id: row.id,
          nameEn: row.nameEn,
          nameSk: row.nameSk,
          expenseEur,
          ...(row.dimension === 'balanceImpact' ? { incomeEur: row.incomeEur } : {}),
        });
      }
    }

    return {
      period: { from: filters.from, to: filters.to },
      totals,
      breakdowns,
    };
  }

  report(query: ReportQueryDto, actorId: string) {
    return this.prisma.$transaction(async (db) => {
      const { read } = await this.access.scope(actorId, db);
      return this.aggregate(reportFilters(query), read, db);
    }, { isolationLevel: 'RepeatableRead' });
  }

  comparison(query: ComparisonQueryDto, actorId: string): Promise<ComparisonResponse> {
    const { grouping, groupId, month } = query;
    if (groupId && grouping !== 'receiptCategory') throw new BadRequestException();
    const { previous, current } = comparisonPeriods(month);
    return this.prisma.$transaction(async (db) => {
      const { read } = await this.access.scope(actorId, db);
      const left = await comparisonAmounts(db, reportFilters(query, previous), read, grouping, groupId);
      const right = await comparisonAmounts(db, reportFilters(query, current), read, grouping, groupId);
      return { grouping, groupId: groupId ?? null, previous, current, ...compareAmounts(left, right) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  dashboard(query: DashboardQueryDto, actorId: string) {
    const filters = reportFilters(query);
    return this.prisma.$transaction(
      async (db) => {
        const { read } = await this.access.scope(actorId, db);
        const report = await this.aggregate(filters, read, db);
        const { balanceEur, assetsEur, liabilitiesEur, missingBalanceCurrencies } = await this.balance(
          query.accountId,
          actorId,
          db,
        );
        const inboxOpen = await db.inboxItem.count({
          where: { status: 'OPEN', ...await this.access.inboxWhere(read, db) },
        });
        const importedReceipts = await this.importedReceipts(filters, read, db);
        return {
          ...report,
          summary: {
            ...report.totals,
            balanceEur,
            assetsEur,
            liabilitiesEur,
            missingBalanceCurrencies,
            inboxOpen,
            importedReceipts,
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  netWorth(query: NetWorthQueryDto, actorId: string): Promise<NetWorthReport> {
    const { from, to, today, months } = netWorthMonths(query);
    const includeArchived = query.includeArchived ?? true;

    return this.prisma.$transaction(
      async (db) => {
        const { read } = await this.access.scope(actorId, db);
        const accounts = read.length
          ? await db.account.findMany({
              where: {
                id: { in: read },
                ...(includeArchived ? {} : { archivedAt: null }),
                ...(query.personId ? { owners: { some: { personId: query.personId } } } : {}),
              },
              orderBy: [{ archivedAt: 'asc' }, { name: 'asc' }, { id: 'asc' }],
            })
          : [];

        const accountMeta: NetWorthAccountMeta[] = accounts.map((a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          currency: a.currency,
          archived: a.archivedAt !== null,
          loan:
            a.type === 'LOAN'
              ? {
                  lenderName: a.lenderName,
                  originalPrincipal: a.originalPrincipal ? toMoneyString(a.originalPrincipal) : null,
                  interestRatePct: a.interestRatePct ? a.interestRatePct.toFixed(4).replace(/\.?0+$/, '') : null,
                  maturityDate: a.maturityDate ? a.maturityDate.toISOString().slice(0, 10) : null,
                  monthlyPayment: a.monthlyPayment ? toMoneyString(a.monthlyPayment) : null,
                }
              : null,
        }));

        const allDates = [...new Set([...months.map((m) => m.date), today])].sort();
        const maxDate = allDates[allDates.length - 1]!;
        const foreignCurrencies = [...new Set(accountMeta.map((a) => a.currency).filter((c) => c !== 'EUR'))];

        const [balanceRows, rateRows] = await Promise.all([
          accountBalancesAtDates(
            db,
            accountMeta.map((a) => a.id),
            allDates,
          ),
          foreignCurrencies.length
            ? db.exchangeRate.findMany({
                where: {
                  currency: { in: foreignCurrencies },
                  source: 'ECB',
                  rateDate: { lte: new Date(`${maxDate}T00:00:00Z`) },
                },
                orderBy: [{ currency: 'asc' }, { rateDate: 'asc' }],
                select: { currency: true, rateDate: true, rate: true },
              })
            : Promise.resolve([]),
        ]);

        const ratesByCurrency = new Map<Currency, CurrencyRateEntry[]>();
        for (const row of rateRows) {
          const list = ratesByCurrency.get(row.currency) ?? [];
          list.push({ date: row.rateDate.toISOString().slice(0, 10), rate: row.rate.toString() });
          ratesByCurrency.set(row.currency, list);
        }

        const balancesByDate = new Map<string, Map<string, { balance: string; valuationAdjustments: string }>>();
        for (const row of balanceRows) {
          let map = balancesByDate.get(row.date);
          if (!map) {
            map = new Map();
            balancesByDate.set(row.date, map);
          }
          map.set(row.accountId, { balance: row.balance, valuationAdjustments: row.valuationAdjustments });
        }

        const currentSummary = summarizeNetWorthPoint(
          today,
          accountMeta,
          balancesByDate.get(today) ?? new Map(),
          ratesByCurrency,
        );

        const series = months.map(({ month, date }) => {
          const summary = summarizeNetWorthPoint(
            date,
            accountMeta,
            balancesByDate.get(date) ?? new Map(),
            ratesByCurrency,
          );
          return { month, ...summary.point };
        });

        return {
          period: { from, to },
          current: {
            ...currentSummary.point,
            accounts: currentSummary.accounts,
          },
          series,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  inflation(query: InflationQueryDto, actorId: string): Promise<InflationReport> {
    const { preset, base, compare, months } = inflationWindows(query);
    const minDate = base.fromDate < compare.fromDate ? base.fromDate : compare.fromDate;
    const maxDate = base.toDate > compare.toDate ? base.toDate : compare.toDate;

    return this.prisma.$transaction(
      async (db) => {
        const { read } = await this.access.scope(actorId, db);
        const rows = await db.receiptItem.findMany({
          where: {
            kind: 'ITEM',
            productId: { not: null },
            quantity: { gt: 0 },
            OR: [
              { reviewedTotalPrice: { gt: 0 } },
              { reviewedTotalPrice: null, totalPrice: { gt: 0 } },
            ],
            ...(query.categoryId ? { product: { categoryId: query.categoryId } } : {}),
            receipt: {
              ...readableReceipts(read),
              status: { in: ['PROCESSED', 'NEEDS_REVIEW'] },
              occurredOn: {
                gte: new Date(`${minDate}T00:00:00Z`),
                lte: new Date(`${maxDate}T00:00:00Z`),
              },
              ...(query.merchantId ? { merchantId: query.merchantId } : {}),
            },
          },
          select: {
            ...priceLineFields,
            product: {
              select: {
                id: true,
                name: true,
                defaultUnit: true,
                brand: { select: { name: true } },
                category: { select: { id: true, nameEn: true, nameSk: true } },
              },
            },
            receipt: { select: { occurredOn: true } },
          },
        });

        const observations: InflationObservation[] = [];
        for (const row of rows) {
          if (!row.product || !row.receipt.occurredOn) continue;
          const normalized = normalizedPriceObservation(row, row.product.defaultUnit);
          if (!normalized || normalized.unitPrice.lte(0)) continue;
          const effectiveTotal = effectiveLineTotal(row);
          if (effectiveTotal.lte(0)) continue;
          const normalizedQty = effectiveTotal.div(normalized.unitPrice);
          observations.push({
            occurredOn: row.receipt.occurredOn.toISOString().slice(0, 10),
            productId: row.product.id,
            productName: row.product.name,
            brandName: row.product.brand?.name ?? null,
            categoryId: row.product.category?.id ?? null,
            categoryNameEn: row.product.category?.nameEn ?? null,
            categoryNameSk: row.product.category?.nameSk ?? null,
            unit: normalized.unit,
            effectiveTotal,
            normalizedQty,
          });
        }

        return computeInflationReport({ preset, base, compare, months, observations });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  predictions(query: PredictionsQueryDto, actorId: string): Promise<PredictionsReport> {
    const today = bratislavaToday();
    const currentMonth = today.slice(0, 7);
    const windowStart = `${shiftMonth(currentMonth, -6)}-01`;
    const monthStart = `${currentMonth}-01`;

    return this.prisma.$transaction(
      async (db) => {
        const { read } = await this.access.scope(actorId, db);
        const targetAccounts = query.accountId
          ? read.filter((id) => id === query.accountId!.toLowerCase())
          : read;

        if (!targetAccounts.length) {
          return computePredictionsReport({
            today,
            horizonMonths: query.months,
            transactions: [],
            loans: [],
            budgets: [],
          });
        }

        const [txRows, loanAccounts, mtdReport] = await Promise.all([
          db.transaction.findMany({
            where: {
              deletedAt: null,
              accountId: { in: targetAccounts },
              type: { in: ['INCOME', 'EXPENSE'] },
              occurredOn: {
                gte: new Date(`${windowStart}T00:00:00Z`),
                lte: new Date(`${today}T00:00:00Z`),
              },
            },
            select: {
              type: true,
              occurredOn: true,
              amountEur: true,
              categoryId: true,
              category: { select: { nameEn: true, nameSk: true } },
              merchantId: true,
              merchant: { select: { name: true } },
              description: true,
              loanPaymentGroupId: true,
            },
          }),
          db.account.findMany({
            where: {
              id: { in: targetAccounts },
              type: 'LOAN',
              archivedAt: null,
              monthlyPayment: { not: null },
            },
            select: { id: true, name: true, currency: true, monthlyPayment: true },
          }),
          this.aggregate(
            {
              from: monthStart,
              to: today,
              accountId: query.accountId,
            },
            targetAccounts,
            db,
          ),
        ]);

        const paidLoanIds = loanAccounts.length
          ? new Set(
              (
                await db.transaction.findMany({
                  where: {
                    deletedAt: null,
                    type: 'TRANSFER',
                    toAccountId: { in: loanAccounts.map((a) => a.id) },
                    occurredOn: {
                      gte: new Date(`${monthStart}T00:00:00Z`),
                      lte: new Date(`${today}T00:00:00Z`),
                    },
                  },
                  select: { toAccountId: true },
                })
              )
                .map((row) => row.toAccountId)
                .filter((id): id is string => Boolean(id)),
            )
          : new Set<string>();

        const asOfDate = new Date(`${today}T00:00:00Z`);
        const loans: PredictionLoanObligation[] = [];
        for (const loan of loanAccounts) {
          if (!loan.monthlyPayment) continue;
          const raw = new Decimal(loan.monthlyPayment.toString());
          if (raw.lte(0)) continue;
          let eur = raw;
          if (loan.currency !== 'EUR') {
            const latest = await this.rates.latest(loan.currency, asOfDate, db);
            if (!latest) continue;
            eur = round2(raw.div(latest.rate.toString()));
          }
          loans.push({
            accountId: loan.id,
            name: loan.name,
            monthlyPaymentEur: eur,
            paidThisMonth: paidLoanIds.has(loan.id),
          });
        }

        const mtdByCategory = new Map(
          mtdReport.breakdowns.category
            .filter((row) => row.id !== null)
            .map((row) => [row.id!, new Decimal(row.expenseEur)]),
        );

        const budgets: PredictionBudgetInput[] =
          await this.budgets.resolveMonthlyBudgetsForPredictions(
            db,
            monthStart.slice(0, 7),
            mtdByCategory,
          );

        const transactions: PredictionTxRow[] = txRows.map((row) => ({
          type: row.type === 'INCOME' ? 'INCOME' : 'EXPENSE',
          occurredOn: row.occurredOn.toISOString().slice(0, 10),
          amountEur: new Decimal(row.amountEur.toString()),
          categoryId: row.categoryId,
          categoryNameEn: row.category?.nameEn ?? null,
          categoryNameSk: row.category?.nameSk ?? null,
          merchantId: row.merchantId,
          merchantName: row.merchant?.name ?? null,
          description: row.description,
          loanPaymentGroupId: row.loanPaymentGroupId,
        }));

        const scheduledRules = await db.recurringRule.findMany({
          where: {
            deletedAt: null,
            isActive: true,
            type: 'EXPENSE',
            accountId: { in: targetAccounts },
          },
          select: {
            id: true,
            name: true,
            amount: true,
            currency: true,
            dayOfMonth: true,
            nextRunOn: true,
            categoryId: true,
            category: { select: { nameEn: true, nameSk: true } },
            occurrences: {
              where: {
                status: 'BOOKED',
                dueOn: { gte: new Date(`${monthStart}T00:00:00Z`) },
              },
              select: { id: true },
              take: 1,
            },
          },
        });
        const scheduled = [];
        for (const rule of scheduledRules) {
          const raw = new Decimal(rule.amount.toString());
          if (raw.lte(0)) continue;
          let eur = raw;
          if (rule.currency !== 'EUR') {
            const latest = await this.rates.latest(rule.currency, asOfDate, db);
            if (!latest) continue;
            eur = round2(raw.div(latest.rate.toString()));
          }
          scheduled.push({
            ruleId: rule.id,
            name: rule.name,
            categoryId: rule.categoryId,
            categoryNameEn: rule.category?.nameEn ?? null,
            categoryNameSk: rule.category?.nameSk ?? null,
            expectedAmountEur: eur,
            expectedDay: rule.dayOfMonth ?? Number(rule.nextRunOn.toISOString().slice(8, 10)),
            paidThisMonth: rule.occurrences.length > 0,
          });
        }

        return computePredictionsReport({
          today,
          horizonMonths: query.months,
          transactions,
          loans,
          budgets,
          scheduled,
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  analytics(query: AnalyticsQueryDto, actorId: string): Promise<AnalyticsReport> {
    const today = bratislavaToday();
    const currentMonth = today.slice(0, 7);
    const months = Array.from({ length: query.months }, (_, i) =>
      shiftMonth(currentMonth, -(query.months - 1 - i)),
    );
    const healthFromDate = `${months[0]!}-01`;

    // YoY 3-month window (latest 3 months vs same 3 months a year earlier)
    const yoyCurrentFrom = shiftMonth(currentMonth, -2);
    const yoyCurrentTo = currentMonth;
    const yoyPriorFrom = shiftMonth(currentMonth, -14);
    const yoyPriorTo = shiftMonth(currentMonth, -12);
    const yoyPriorFromDate = `${yoyPriorFrom}-01`;
    const yoyPriorToDate = monthPeriod(yoyPriorTo).to;
    const yoyCurrentFromDate = `${yoyCurrentFrom}-01`;
    const yoyCurrentToDate = today;

    // Shop basket lookback start date
    const basketStartObj = new Date(`${today}T00:00:00Z`);
    basketStartObj.setUTCDate(basketStartObj.getUTCDate() - query.basketDays);
    const basketFromDate = basketStartObj.toISOString().slice(0, 10);

    const receiptMinDate = [yoyPriorFromDate, basketFromDate].sort()[0]!;

    return this.prisma.$transaction(
      async (db) => {
        const { read } = await this.access.scope(actorId, db);
        const accounts = read.length
          ? await db.account.findMany({
              where: {
                id: { in: read },
                ...(query.personId ? { owners: { some: { personId: query.personId } } } : {}),
              },
              select: { id: true, name: true, type: true, currency: true, archivedAt: true },
            })
          : [];
        const scopedIds = accounts.map((a) => a.id);

        if (!scopedIds.length) {
          return {
            asOf: today,
            financialHealth: computeFinancialHealth({
              months,
              currentMonth,
              monthlyCashFlow: new Map(),
              liquidAssetsEur: '0.00',
              missingCurrencies: [],
            }),
            shopBasket: computeShopBasket(query.basketDays, []),
            yoy: computeYoyAndVolumePrice({
              prior: { from: yoyPriorFrom, to: yoyPriorTo },
              current: { from: yoyCurrentFrom, to: yoyCurrentTo },
              categoryRows: [],
              productRows: [],
            }),
          };
        }

        const liquidAccounts: NetWorthAccountMeta[] = accounts
          .filter((a) => a.type === 'BANK' || a.type === 'CASH' || a.type === 'SAVINGS')
          .map((a) => ({
            id: a.id,
            name: a.name,
            type: a.type,
            currency: a.currency,
            archived: a.archivedAt !== null,
            loan: null,
          }));
        const liquidForeignCurrencies = [
          ...new Set(liquidAccounts.map((a) => a.currency).filter((c) => c !== 'EUR')),
        ];

        const [healthReport, yoyPriorReport, yoyCurrentReport, liquidBalances, liquidRates, receiptRows] =
          await Promise.all([
            this.aggregate({ from: healthFromDate, to: today }, scopedIds, db),
            this.aggregate({ from: yoyPriorFromDate, to: yoyPriorToDate }, scopedIds, db),
            this.aggregate({ from: yoyCurrentFromDate, to: yoyCurrentToDate }, scopedIds, db),
            accountBalancesAtDates(
              db,
              liquidAccounts.map((a) => a.id),
              [today],
            ),
            liquidForeignCurrencies.length
              ? db.exchangeRate.findMany({
                  where: {
                    currency: { in: liquidForeignCurrencies },
                    source: 'ECB',
                    rateDate: { lte: new Date(`${today}T00:00:00Z`) },
                  },
                  orderBy: [{ currency: 'asc' }, { rateDate: 'asc' }],
                  select: { currency: true, rateDate: true, rate: true },
                })
              : Promise.resolve([]),
            db.receiptItem.findMany({
              where: {
                kind: 'ITEM',
                productId: { not: null },
                quantity: { gt: 0 },
                OR: [
                  { reviewedTotalPrice: { gt: 0 } },
                  { reviewedTotalPrice: null, totalPrice: { gt: 0 } },
                ],
                receipt: {
                  ...(query.personId ? { accountId: { in: scopedIds } } : readableReceipts(scopedIds)),
                  status: { in: ['PROCESSED', 'NEEDS_REVIEW'] },
                  occurredOn: {
                    gte: new Date(`${receiptMinDate}T00:00:00Z`),
                    lte: new Date(`${today}T00:00:00Z`),
                  },
                },
              },
              select: {
                ...priceLineFields,
                product: {
                  select: {
                    id: true,
                    name: true,
                    defaultUnit: true,
                    brand: { select: { name: true } },
                  },
                },
                receipt: {
                  select: {
                    occurredOn: true,
                    merchantId: true,
                    merchant: { select: { id: true, name: true } },
                  },
                },
              },
            }),
          ]);

        // 1. Financial Health
        const ratesByCurrency = new Map<Currency, CurrencyRateEntry[]>();
        for (const row of liquidRates) {
          const list = ratesByCurrency.get(row.currency) ?? [];
          list.push({ date: row.rateDate.toISOString().slice(0, 10), rate: row.rate.toString() });
          ratesByCurrency.set(row.currency, list);
        }
        const byLiquidId = new Map(
          liquidBalances.map((r) => [
            r.accountId,
            { balance: r.balance, valuationAdjustments: r.valuationAdjustments },
          ]),
        );
        const liquidSummary = summarizeNetWorthPoint(today, liquidAccounts, byLiquidId, ratesByCurrency);

        const monthlyCashFlow = new Map<string, AnalyticsMonthCashFlow>();
        for (const row of healthReport.breakdowns.monthly) {
          monthlyCashFlow.set(row.month, {
            month: row.month,
            incomeEur: new Decimal(row.incomeEur),
            expenseEur: new Decimal(row.expenseEur),
          });
        }
        const activeGoals = await db.savingsGoal.findMany({
          where: { archivedAt: null, accountId: { in: scopedIds } },
          select: { allocatedAmount: true, isEmergencyFund: true, account: { select: { currency: true } } },
        });
        let earmarkedGoalsEur = new Decimal(0);
        let emergencyGoalEur = new Decimal(0);
        const todayDate = new Date(`${today}T00:00:00Z`);
        for (const goal of activeGoals) {
          const raw = new Decimal(goal.allocatedAmount.toString());
          if (raw.lte(0)) continue;
          let eur = raw;
          if (goal.account.currency !== 'EUR') {
            const latest = await this.rates.latest(goal.account.currency, todayDate, db);
            if (!latest) continue;
            eur = round2(raw.div(latest.rate.toString()));
          }
          if (goal.isEmergencyFund) emergencyGoalEur = emergencyGoalEur.plus(eur);
          else earmarkedGoalsEur = earmarkedGoalsEur.plus(eur);
        }

        const financialHealth = computeFinancialHealth({
          months,
          currentMonth,
          monthlyCashFlow,
          liquidAssetsEur: liquidSummary.point.liquidEur,
          earmarkedGoalsEur,
          emergencyGoalEur,
          missingCurrencies: liquidSummary.point.missingCurrencies,
        });

        // 2. Shop Basket + YoY Volume-vs-Price observations
        const basketObs: AnalyticsBasketObservation[] = [];
        const yoyProducts = new Map<string, AnalyticsProductPeriodRow>();

        for (const row of receiptRows) {
          if (!row.product || !row.receipt.occurredOn) continue;
          const normalized = normalizedPriceObservation(row, row.product.defaultUnit);
          if (!normalized || normalized.unitPrice.lte(0)) continue;
          const occurredOn = row.receipt.occurredOn.toISOString().slice(0, 10);
          const effectiveTotal = effectiveLineTotal(row);
          if (effectiveTotal.lte(0)) continue;
          const normalizedQty = effectiveTotal.div(normalized.unitPrice);

          if (occurredOn >= basketFromDate && row.receipt.merchant) {
            basketObs.push({
              occurredOn,
              merchantId: row.receipt.merchant.id,
              merchantName: row.receipt.merchant.name,
              productId: row.product.id,
              productName: row.product.name,
              brandName: row.product.brand?.name ?? null,
              unit: normalized.unit,
              unitPrice: normalized.unitPrice,
            });
          }

          const inPrior = occurredOn >= yoyPriorFromDate && occurredOn <= yoyPriorToDate;
          const inCurrent = occurredOn >= yoyCurrentFromDate && occurredOn <= yoyCurrentToDate;
          if (inPrior || inCurrent) {
            const key = `${row.product.id}:${normalized.unit}`;
            let entry = yoyProducts.get(key);
            if (!entry) {
              entry = {
                productId: row.product.id,
                productName: row.product.name,
                brandName: row.product.brand?.name ?? null,
                unit: normalized.unit,
                priorSpend: new Decimal(0),
                priorQty: new Decimal(0),
                currentSpend: new Decimal(0),
                currentQty: new Decimal(0),
              };
              yoyProducts.set(key, entry);
            }
            if (inPrior) {
              entry.priorSpend = entry.priorSpend.plus(effectiveTotal);
              entry.priorQty = entry.priorQty.plus(normalizedQty);
            }
            if (inCurrent) {
              entry.currentSpend = entry.currentSpend.plus(effectiveTotal);
              entry.currentQty = entry.currentQty.plus(normalizedQty);
            }
          }
        }

        // 3. YoY Category merge
        const catMap = new Map<string, AnalyticsYoyCategoryInput>();
        for (const row of yoyPriorReport.breakdowns.category) {
          const key = row.id ?? '__uncategorized__';
          catMap.set(key, {
            categoryId: row.id,
            nameEn: row.nameEn,
            nameSk: row.nameSk,
            priorEur: new Decimal(row.expenseEur),
            currentEur: new Decimal(0),
          });
        }
        for (const row of yoyCurrentReport.breakdowns.category) {
          const key = row.id ?? '__uncategorized__';
          const existing = catMap.get(key);
          if (existing) {
            existing.currentEur = new Decimal(row.expenseEur);
          } else {
            catMap.set(key, {
              categoryId: row.id,
              nameEn: row.nameEn,
              nameSk: row.nameSk,
              priorEur: new Decimal(0),
              currentEur: new Decimal(row.expenseEur),
            });
          }
        }

        return {
          asOf: today,
          financialHealth,
          shopBasket: computeShopBasket(query.basketDays, basketObs),
          yoy: computeYoyAndVolumePrice({
            prior: { from: yoyPriorFrom, to: yoyPriorTo },
            current: { from: yoyCurrentFrom, to: yoyCurrentTo },
            categoryRows: [...catMap.values()],
            productRows: [...yoyProducts.values()],
          }),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async filterOptions(actorId: string) {
    const { read } = await this.access.scope(actorId);
    const named = {
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' as const }, { id: 'asc' as const }],
    };
    const [accounts, persons, categories, merchants, events, tags] =
      await Promise.all([
        this.prisma.account.findMany({
          where: { id: { in: read } },
          select: { id: true, name: true, currency: true },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.person.findMany(named),
        this.categories.list(true),
        this.prisma.merchant.findMany({ ...named, where: { OR: [
          { receipts: { some: readableReceipts(read) } },
          { transactions: { some: { accountId: { in: read } } } },
        ] } }),
        this.prisma.event.findMany(named),
        this.prisma.tag.findMany({ ...named, where: { deletedAt: null } }),
      ]);
    return { accounts, persons, categories, merchants, events, tags };
  }

  private async balance(
    accountId: string | undefined,
    actorId: string,
    db: Prisma.TransactionClient,
  ) {
    const asOf = new Date(`${bratislavaToday()}T00:00:00Z`);
    const rateCache = new Map<Currency, string | null>();
    const missing = new Set<Currency>();
    let assets = new Decimal(0);
    let liabilities = new Decimal(0);

    for (const account of await this.accounts.readable(actorId, true, db)) {
      if (accountId && account.id !== accountId.toLowerCase()) continue;
      const amount = new Decimal(account.balance);
      if (amount.isZero()) continue;

      let amountEur: Decimal;
      if (account.currency === 'EUR') {
        amountEur = round2(amount);
      } else {
        if (!rateCache.has(account.currency)) {
          const latest = await this.rates.latest(account.currency, asOf, db);
          rateCache.set(account.currency, latest ? latest.rate.toString() : null);
        }
        const rate = rateCache.get(account.currency);
        if (!rate) {
          missing.add(account.currency);
          continue;
        }
        amountEur = round2(amount.div(rate));
      }

      if (amountEur.greaterThanOrEqualTo(0)) assets = assets.plus(amountEur);
      else liabilities = liabilities.plus(amountEur.abs());
    }

    const missingBalanceCurrencies = [...missing].sort();
    const hasMissing = missingBalanceCurrencies.length > 0;
    return {
      balanceEur: hasMissing ? null : toMoneyString(assets.minus(liabilities)),
      assetsEur: hasMissing ? null : toMoneyString(assets),
      liabilitiesEur: hasMissing ? null : toMoneyString(liabilities),
      missingBalanceCurrencies,
    };
  }

  private async importedReceipts(
    { from, to, accountId, personId, balanceImpact }: ReportFilters,
    read: string[],
    db: Prisma.TransactionClient,
  ) {
    const beneficiary =
      personId === 'household'
        ? Prisma.sql`AND r.beneficiary_id IS NULL`
        : personId
          ? Prisma.sql`AND r.beneficiary_id = ${personId}::uuid`
          : Prisma.empty;
    const [result] = await db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::integer AS count
      FROM receipts r
      WHERE r.status IN ('PROCESSED', 'NEEDS_REVIEW')
        AND (r.account_id IS NULL OR r.account_id = ANY(${read}::uuid[]))
        AND r.created_at >= (${from}::date::timestamp AT TIME ZONE 'Europe/Bratislava')
        AND r.created_at < ((${to}::date + 1)::timestamp AT TIME ZONE 'Europe/Bratislava')
        ${accountId ? Prisma.sql`AND r.account_id = ${accountId}::uuid` : Prisma.empty}
        ${balanceImpact ? Prisma.sql`AND r.affects_balance = ${balanceImpact === 'CHANGED'}` : Prisma.empty}
        ${beneficiary}
    `;
    return result!.count;
  }
}
