import { Decimal } from 'decimal.js';
import { round2, toMoneyString } from '../transactions/money.js';
import { monthPeriod, shiftMonth } from './reporting.dto.js';

export interface PredictionTxRow {
  type: 'INCOME' | 'EXPENSE';
  occurredOn: string; // YYYY-MM-DD
  amountEur: Decimal;
  categoryId: string | null;
  categoryNameEn: string | null;
  categoryNameSk: string | null;
  merchantId: string | null;
  merchantName: string | null;
  description: string | null;
  loanPaymentGroupId: string | null;
}

export interface PredictionLoanObligation {
  accountId: string;
  name: string;
  monthlyPaymentEur: Decimal;
  paidThisMonth: boolean;
}

export interface PredictionScheduledObligation {
  ruleId: string;
  name: string;
  categoryId: string | null;
  categoryNameEn: string | null;
  categoryNameSk: string | null;
  expectedAmountEur: Decimal;
  expectedDay: number | null;
  paidThisMonth: boolean;
}

export interface PredictionBudgetInput {
  categoryId: string;
  nameEn: string;
  nameSk: string;
  limitEur: Decimal;
  actualMtdEur: Decimal;
}

export interface RecurringExpenseItem {
  key: string;
  label: string;
  source: 'DETECTED' | 'LOAN' | 'SCHEDULED';
  categoryId: string | null;
  categoryNameEn: string | null;
  categoryNameSk: string | null;
  expectedAmountEur: string;
  occurrences: number;
  expectedDay: number | null;
  paidThisMonth: boolean;
}

export interface BudgetPaceItem {
  categoryId: string;
  nameEn: string;
  nameSk: string;
  limitEur: string;
  actualMtdEur: string;
  projectedMonthEndEur: string;
  projectedUtilizationPct: string;
  status: 'ON_TRACK' | 'AT_RISK' | 'OVER_BUDGET';
}

export interface ForecastMonthPoint {
  month: string;
  expectedIncomeEur: string;
  expectedExpenseEur: string;
  lowExpenseEur: string;
  highExpenseEur: string;
  expectedNetEur: string;
}

export interface PredictionsReport {
  asOf: string;
  currentMonth: {
    month: string;
    daysInMonth: number;
    elapsedDays: number;
    remainingDays: number;
    actualMtdIncomeEur: string;
    actualMtdExpenseEur: string;
    upcomingRecurringEur: string;
    projectedVariableRemainingEur: string;
    projectedIncomeEur: string;
    projectedExpenseEur: string;
    projectedNetEur: string;
  };
  recurring: RecurringExpenseItem[];
  budgetWatch: BudgetPaceItem[];
  forecast: ForecastMonthPoint[];
  methodology: {
    trailingMonthsUsed: number;
    detectedRecurringCount: number;
    loanObligationsCount: number;
    limitedHistory: boolean;
  };
}

function medianDecimal(values: Decimal[]): Decimal {
  if (!values.length) return new Decimal(0);
  const sorted = [...values].sort((a, b) => a.comparedTo(b));
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : sorted[mid - 1]!.plus(sorted[mid]!).div(2);
}

function daysInCalendarMonth(ym: string): number {
  return Number(monthPeriod(ym).to.slice(8, 10));
}

function recurringKey(tx: PredictionTxRow): { key: string; label: string } | null {
  if (tx.loanPaymentGroupId) return null;
  if (tx.merchantId) {
    return {
      key: `m:${tx.merchantId}:${tx.categoryId ?? ''}`,
      label: tx.merchantName ?? tx.description?.trim() ?? 'Recurring bill',
    };
  }
  const normalized = tx.description?.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized || normalized.length < 2) return null;
  return {
    key: `d:${normalized}:${tx.categoryId ?? ''}`,
    label: tx.description!.trim(),
  };
}

export function computePredictionsReport(params: {
  today: string; // YYYY-MM-DD
  horizonMonths: number;
  transactions: PredictionTxRow[];
  loans: PredictionLoanObligation[];
  budgets: PredictionBudgetInput[];
  scheduled?: PredictionScheduledObligation[];
}): PredictionsReport {
  const { today, horizonMonths, transactions, loans, budgets, scheduled = [] } = params;
  const currentMonth = today.slice(0, 7);
  const daysInMonth = daysInCalendarMonth(currentMonth);
  const elapsedDays = Math.min(daysInMonth, Math.max(1, Number(today.slice(8, 10))));
  const remainingDays = Math.max(0, daysInMonth - elapsedDays);

  const completedMonths = Array.from({ length: 6 }, (_, i) => shiftMonth(currentMonth, -(6 - i)));
  const completedSet = new Set(completedMonths);

  // 1. Group transactions by month and detect recurring expenses across the 6 completed months
  const monthIncome = new Map<string, Decimal>();
  const monthExpense = new Map<string, Decimal>();
  let actualMtdIncome = new Decimal(0);
  let actualMtdExpense = new Decimal(0);

  const candidateMonths = new Map<
    string,
    {
      label: string;
      categoryId: string | null;
      categoryNameEn: string | null;
      categoryNameSk: string | null;
      byMonth: Map<string, Decimal>;
      days: number[];
      paidThisMonth: boolean;
    }
  >();

  // Category trailing monthly spend (completed months) for per-category pace
  const categoryCompletedExpense = new Map<string, Map<string, Decimal>>();

  for (const tx of transactions) {
    const ym = tx.occurredOn.slice(0, 7);
    if (ym === currentMonth) {
      if (tx.type === 'INCOME') actualMtdIncome = actualMtdIncome.plus(tx.amountEur);
      else actualMtdExpense = actualMtdExpense.plus(tx.amountEur);
    } else if (completedSet.has(ym)) {
      if (tx.type === 'INCOME') {
        monthIncome.set(ym, (monthIncome.get(ym) ?? new Decimal(0)).plus(tx.amountEur));
      } else {
        monthExpense.set(ym, (monthExpense.get(ym) ?? new Decimal(0)).plus(tx.amountEur));
        if (tx.categoryId) {
          let catMonths = categoryCompletedExpense.get(tx.categoryId);
          if (!catMonths) {
            catMonths = new Map();
            categoryCompletedExpense.set(tx.categoryId, catMonths);
          }
          catMonths.set(ym, (catMonths.get(ym) ?? new Decimal(0)).plus(tx.amountEur));
        }
      }
    }

    if (tx.type !== 'EXPENSE') continue;
    const rk = recurringKey(tx);
    if (!rk) continue;
    let entry = candidateMonths.get(rk.key);
    if (!entry) {
      entry = {
        label: rk.label,
        categoryId: tx.categoryId,
        categoryNameEn: tx.categoryNameEn,
        categoryNameSk: tx.categoryNameSk,
        byMonth: new Map(),
        days: [],
        paidThisMonth: false,
      };
      candidateMonths.set(rk.key, entry);
    }
    if (ym === currentMonth) {
      entry.paidThisMonth = true;
    } else if (completedSet.has(ym)) {
      entry.byMonth.set(ym, (entry.byMonth.get(ym) ?? new Decimal(0)).plus(tx.amountEur));
      entry.days.push(Number(tx.occurredOn.slice(8, 10)));
    }
  }

  const detectedKeys = new Set<string>();
  const recurring: RecurringExpenseItem[] = [];
  const recurringByMonth = new Map<string, Decimal>();

  for (const [key, entry] of candidateMonths) {
    const amounts = [...entry.byMonth.values()].filter((v) => v.gt(0));
    if (amounts.length < 3) continue;
    const med = medianDecimal(amounts);
    if (med.lte(0)) continue;
    let min = amounts[0]!;
    let max = amounts[0]!;
    for (const v of amounts) {
      if (v.lt(min)) min = v;
      if (v.gt(max)) max = v;
    }
    if (max.minus(min).div(med).gt('0.25')) continue;

    detectedKeys.add(key);
    for (const [ym, amt] of entry.byMonth) {
      recurringByMonth.set(ym, (recurringByMonth.get(ym) ?? new Decimal(0)).plus(amt));
    }

    const sortedDays = [...entry.days].sort((a, b) => a - b);
    const expectedDay = sortedDays.length ? sortedDays[Math.floor(sortedDays.length / 2)]! : null;

    recurring.push({
      key,
      label: entry.label,
      source: 'DETECTED',
      categoryId: entry.categoryId,
      categoryNameEn: entry.categoryNameEn,
      categoryNameSk: entry.categoryNameSk,
      expectedAmountEur: toMoneyString(round2(med)),
      occurrences: amounts.length,
      expectedDay,
      paidThisMonth: entry.paidThisMonth,
    });
  }

  for (const loan of loans) {
    if (loan.monthlyPaymentEur.lte(0)) continue;
    recurring.push({
      key: `loan:${loan.accountId}`,
      label: loan.name,
      source: 'LOAN',
      categoryId: null,
      categoryNameEn: null,
      categoryNameSk: null,
      expectedAmountEur: toMoneyString(round2(loan.monthlyPaymentEur)),
      occurrences: 6,
      expectedDay: null,
      paidThisMonth: loan.paidThisMonth,
    });
  }

  for (const item of scheduled) {
    if (item.expectedAmountEur.lte(0)) continue;
    recurring.push({
      key: `rule:${item.ruleId}`,
      label: item.name,
      source: 'SCHEDULED',
      categoryId: item.categoryId,
      categoryNameEn: item.categoryNameEn,
      categoryNameSk: item.categoryNameSk,
      expectedAmountEur: toMoneyString(round2(item.expectedAmountEur)),
      occurrences: 1,
      expectedDay: item.expectedDay,
      paidThisMonth: item.paidThisMonth,
    });
  }

  recurring.sort((a, b) => {
    if (a.paidThisMonth !== b.paidThisMonth) return a.paidThisMonth ? 1 : -1;
    return new Decimal(b.expectedAmountEur).comparedTo(a.expectedAmountEur);
  });

  // 2. Active completed months (months with any income or expense)
  const activeCompletedMonths = completedMonths.filter(
    (ym) => (monthExpense.get(ym)?.gt(0) ?? false) || (monthIncome.get(ym)?.gt(0) ?? false),
  );
  const recent3 = activeCompletedMonths.slice(-3);

  // Variable daily spend rate from trailing completed months
  let variableDailyRate = new Decimal(0);
  if (recent3.length > 0) {
    let rateSum = new Decimal(0);
    for (const ym of recent3) {
      const totalExp = monthExpense.get(ym) ?? new Decimal(0);
      const recExp = recurringByMonth.get(ym) ?? new Decimal(0);
      const variable = Decimal.max(0, totalExp.minus(recExp));
      rateSum = rateSum.plus(variable.div(daysInCalendarMonth(ym)));
    }
    variableDailyRate = rateSum.div(recent3.length);
  } else if (actualMtdExpense.gt(0)) {
    // Fallback when no completed prior months exist: pace from MTD non-recurring expenses
    let paidRecurringMtd = new Decimal(0);
    for (const tx of transactions) {
      if (tx.type !== 'EXPENSE' || tx.occurredOn.slice(0, 7) !== currentMonth) continue;
      const rk = recurringKey(tx);
      if (rk && detectedKeys.has(rk.key)) paidRecurringMtd = paidRecurringMtd.plus(tx.amountEur);
    }
    variableDailyRate = Decimal.max(0, actualMtdExpense.minus(paidRecurringMtd)).div(elapsedDays);
  }

  let upcomingRecurring = new Decimal(0);
  let totalMonthlyRecurring = new Decimal(0);
  for (const item of recurring) {
    const amt = new Decimal(item.expectedAmountEur);
    totalMonthlyRecurring = totalMonthlyRecurring.plus(amt);
    if (!item.paidThisMonth) upcomingRecurring = upcomingRecurring.plus(amt);
  }

  const projectedVariableRemaining = round2(variableDailyRate.times(remainingDays));
  const projectedExpense = round2(actualMtdExpense.plus(upcomingRecurring).plus(projectedVariableRemaining));

  const completedIncomes = activeCompletedMonths.map((ym) => monthIncome.get(ym) ?? new Decimal(0));
  const typicalIncome = completedIncomes.length ? round2(medianDecimal(completedIncomes)) : new Decimal(0);
  const projectedIncome = round2(Decimal.max(actualMtdIncome, typicalIncome));
  const projectedNet = round2(projectedIncome.minus(projectedExpense));

  // 3. Per-category budget pace watch
  const budgetWatch: BudgetPaceItem[] = budgets
    .map((b) => {
      let unpaidRecurringCat = new Decimal(0);
      let paidRecurringCat = new Decimal(0);
      for (const item of recurring) {
        if (item.categoryId !== b.categoryId) continue;
        const amt = new Decimal(item.expectedAmountEur);
        if (item.paidThisMonth) paidRecurringCat = paidRecurringCat.plus(amt);
        else unpaidRecurringCat = unpaidRecurringCat.plus(amt);
      }

      const catHistory = categoryCompletedExpense.get(b.categoryId);
      const historyValues = recent3
        .map((ym) => ({ ym, amt: catHistory?.get(ym) ?? new Decimal(0) }))
        .filter((x) => x.amt.gt(0));

      let catVarDailyRate = new Decimal(0);
      if (historyValues.length > 0) {
        let sumRate = new Decimal(0);
        for (const h of historyValues) {
          // subtract monthly recurring belonging to this category
          const catRec = recurring
            .filter((r) => r.categoryId === b.categoryId && r.source === 'DETECTED')
            .reduce((acc, r) => acc.plus(r.expectedAmountEur), new Decimal(0));
          sumRate = sumRate.plus(Decimal.max(0, h.amt.minus(catRec)).div(daysInCalendarMonth(h.ym)));
        }
        catVarDailyRate = sumRate.div(historyValues.length);
      } else {
        catVarDailyRate = Decimal.max(0, b.actualMtdEur.minus(paidRecurringCat)).div(elapsedDays);
      }

      const projectedEnd = round2(
        b.actualMtdEur.plus(unpaidRecurringCat).plus(catVarDailyRate.times(remainingDays)),
      );
      const utilPct = b.limitEur.gt(0) ? projectedEnd.div(b.limitEur).times(100) : new Decimal(0);
      const status: BudgetPaceItem['status'] = projectedEnd.gt(b.limitEur)
        ? 'OVER_BUDGET'
        : utilPct.gte(90)
          ? 'AT_RISK'
          : 'ON_TRACK';

      return {
        categoryId: b.categoryId,
        nameEn: b.nameEn,
        nameSk: b.nameSk,
        limitEur: toMoneyString(round2(b.limitEur)),
        actualMtdEur: toMoneyString(round2(b.actualMtdEur)),
        projectedMonthEndEur: toMoneyString(projectedEnd),
        projectedUtilizationPct: utilPct.toFixed(1),
        status,
        _utilSort: utilPct,
      };
    })
    .sort((a, b) => b._utilSort.comparedTo(a._utilSort))
    .map(({ _utilSort: _, ...rest }) => rest);

  // 4. Forward 1..N month cash-flow forecast
  const completedExpenses = activeCompletedMonths.map((ym) => monthExpense.get(ym) ?? new Decimal(0));
  const avgVariableMonthly = round2(variableDailyRate.times(30));
  const expectedMonthlyExpense =
    completedExpenses.length > 0
      ? round2(Decimal.max(totalMonthlyRecurring.plus(avgVariableMonthly), medianDecimal(completedExpenses)))
      : round2(totalMonthlyRecurring.plus(avgVariableMonthly));

  let lowMonthlyExpense: Decimal;
  let highMonthlyExpense: Decimal;
  if (completedExpenses.length >= 2) {
    let minExp = completedExpenses[0]!;
    let maxExp = completedExpenses[0]!;
    for (const v of completedExpenses) {
      if (v.lt(minExp)) minExp = v;
      if (v.gt(maxExp)) maxExp = v;
    }
    lowMonthlyExpense = round2(Decimal.min(minExp, expectedMonthlyExpense));
    highMonthlyExpense = round2(Decimal.max(maxExp, expectedMonthlyExpense));
  } else {
    lowMonthlyExpense = round2(expectedMonthlyExpense.times('0.85'));
    highMonthlyExpense = round2(expectedMonthlyExpense.times('1.15'));
  }

  const forecast: ForecastMonthPoint[] = Array.from({ length: horizonMonths }, (_, idx) => {
    const month = shiftMonth(currentMonth, idx + 1);
    return {
      month,
      expectedIncomeEur: toMoneyString(typicalIncome),
      expectedExpenseEur: toMoneyString(expectedMonthlyExpense),
      lowExpenseEur: toMoneyString(lowMonthlyExpense),
      highExpenseEur: toMoneyString(highMonthlyExpense),
      expectedNetEur: toMoneyString(round2(typicalIncome.minus(expectedMonthlyExpense))),
    };
  });

  return {
    asOf: today,
    currentMonth: {
      month: currentMonth,
      daysInMonth,
      elapsedDays,
      remainingDays,
      actualMtdIncomeEur: toMoneyString(round2(actualMtdIncome)),
      actualMtdExpenseEur: toMoneyString(round2(actualMtdExpense)),
      upcomingRecurringEur: toMoneyString(round2(upcomingRecurring)),
      projectedVariableRemainingEur: toMoneyString(projectedVariableRemaining),
      projectedIncomeEur: toMoneyString(projectedIncome),
      projectedExpenseEur: toMoneyString(projectedExpense),
      projectedNetEur: toMoneyString(projectedNet),
    },
    recurring,
    budgetWatch,
    forecast,
    methodology: {
      trailingMonthsUsed: activeCompletedMonths.length,
      detectedRecurringCount: recurring.filter((r) => r.source === 'DETECTED').length,
      loanObligationsCount: recurring.filter((r) => r.source === 'LOAN').length,
      limitedHistory: activeCompletedMonths.length < 3,
    },
  };
}
