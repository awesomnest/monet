import 'reflect-metadata';
import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { computePredictionsReport, type PredictionTxRow } from './predictions-query.js';

describe('computePredictionsReport', () => {
  it('detects recurring bills, includes unpaid loans, flags over-budget categories, and projects 3 forward months', () => {
    const transactions: PredictionTxRow[] = [
      // 4 completed months (Jul, Aug, Sep, Oct 2026): Salary €2500, Rent €800 on day 2, Groceries €300
      ...['2026-07', '2026-08', '2026-09', '2026-10'].flatMap((ym): PredictionTxRow[] => [
        {
          type: 'INCOME', occurredOn: `${ym}-10`, amountEur: new Decimal('2500.00'),
          categoryId: null, categoryNameEn: null, categoryNameSk: null,
          merchantId: null, merchantName: null, description: 'Salary', loanPaymentGroupId: null,
        },
        {
          type: 'EXPENSE', occurredOn: `${ym}-02`, amountEur: new Decimal('800.00'),
          categoryId: 'housing', categoryNameEn: 'Housing', categoryNameSk: 'Bývanie',
          merchantId: null, merchantName: null, description: 'Monthly Rent', loanPaymentGroupId: null,
        },
        {
          type: 'EXPENSE', occurredOn: `${ym}-14`, amountEur: new Decimal('300.00'),
          categoryId: 'groceries', categoryNameEn: 'Groceries', categoryNameSk: 'Potraviny',
          merchantId: null, merchantName: null, description: `Supermarket ${ym}`, loanPaymentGroupId: null,
        },
      ]),
      // Current month (Nov 2026, today = 2026-11-15): Rent NOT yet paid, Groceries already €220 MTD
      {
        type: 'EXPENSE', occurredOn: '2026-11-10', amountEur: new Decimal('220.00'),
        categoryId: 'groceries', categoryNameEn: 'Groceries', categoryNameSk: 'Potraviny',
        merchantId: null, merchantName: null, description: 'Groceries Nov', loanPaymentGroupId: null,
      },
    ];

    const report = computePredictionsReport({
      today: '2026-11-15',
      horizonMonths: 3,
      transactions,
      loans: [
        { accountId: 'loan-1', name: 'Car Loan', monthlyPaymentEur: new Decimal('250.00'), paidThisMonth: false },
      ],
      budgets: [
        {
          categoryId: 'groceries', nameEn: 'Groceries', nameSk: 'Potraviny',
          limitEur: new Decimal('300.00'), actualMtdEur: new Decimal('220.00'),
        },
      ],
    });

    // Detects Monthly Rent (€800) + Car Loan (€250) as unpaid recurring = €1050.00
    expect(report.recurring).toHaveLength(2);
    expect(report.currentMonth.upcomingRecurringEur).toBe('1050.00');
    expect(report.currentMonth.actualMtdExpenseEur).toBe('220.00');
    // Variable rate across Aug(31), Sep(30), Oct(31): ~9.78/day * 15 remaining days ~= 146.77
    expect(new Decimal(report.currentMonth.projectedExpenseEur).gt('1400')).toBe(true);
    expect(report.currentMonth.projectedIncomeEur).toBe('2500.00');

    // Groceries: €220 MTD + ~€146.77 remaining > €300 budget -> OVER_BUDGET
    expect(report.budgetWatch[0]).toMatchObject({
      categoryId: 'groceries',
      status: 'OVER_BUDGET',
    });

    // Forward forecast has 3 months (2026-12, 2027-01, 2027-02)
    expect(report.forecast).toHaveLength(3);
    expect(report.forecast.map((f) => f.month)).toEqual(['2026-12', '2027-01', '2027-02']);
    expect(report.forecast[0]!.expectedIncomeEur).toBe('2500.00');
    expect(report.methodology).toEqual({
      trailingMonthsUsed: 4,
      detectedRecurringCount: 1,
      loanObligationsCount: 1,
      limitedHistory: false,
    });
  });

  it('handles sparse/empty history gracefully with limitedHistory flag', () => {
    const report = computePredictionsReport({
      today: '2026-11-15',
      horizonMonths: 3,
      transactions: [],
      loans: [],
      budgets: [],
    });
    expect(report.currentMonth.projectedExpenseEur).toBe('0.00');
    expect(report.methodology.limitedHistory).toBe(true);
    expect(report.forecast).toHaveLength(3);
  });
});
