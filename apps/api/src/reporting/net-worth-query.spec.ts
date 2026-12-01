import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  latestRateOnOrBefore,
  summarizeNetWorthPoint,
  type CurrencyRateEntry,
  type NetWorthAccountMeta,
} from './net-worth-query.js';
import { netWorthMonths } from './reporting.dto.js';

describe('netWorthMonths', () => {
  it('defaults to 12 months ending in the current month using today as the final date', () => {
    const result = netWorthMonths({}, '2026-11-26');
    expect(result.from).toBe('2025-12');
    expect(result.to).toBe('2026-11');
    expect(result.months).toHaveLength(12);
    expect(result.months[0]).toEqual({ month: '2025-12', date: '2025-12-31' });
    expect(result.months[10]).toEqual({ month: '2026-10', date: '2026-10-31' });
    expect(result.months[11]).toEqual({ month: '2026-11', date: '2026-11-26' });
  });

  it('rejects inverted ranges, future months, and ranges over 60 months', () => {
    expect(() => netWorthMonths({ from: '2026-06', to: '2026-05' }, '2026-11-26')).toThrow();
    expect(() => netWorthMonths({ from: '2026-01', to: '2026-12' }, '2026-11-26')).toThrow();
    expect(() => netWorthMonths({ from: '2020-01', to: '2026-11' }, '2026-11-26')).toThrow();
  });
});

describe('summarizeNetWorthPoint', () => {
  const accounts: NetWorthAccountMeta[] = [
    { id: 'bank', name: 'Checking', type: 'BANK', currency: 'EUR', archived: false, loan: null },
    { id: 'etf', name: 'ETF', type: 'INVESTMENT', currency: 'USD', archived: false, loan: null },
    { id: 'cc', name: 'Visa', type: 'CREDIT_CARD', currency: 'EUR', archived: false, loan: null },
    { id: 'loan', name: 'Mortgage', type: 'LOAN', currency: 'EUR', archived: false, loan: null },
  ];

  it('computes exact EUR assets, liabilities, groups, and unrealized gain with historical ECB rates', () => {
    const rates = new Map<'USD', CurrencyRateEntry[]>([
      [
        'USD',
        [
          { date: '2026-01-02', rate: '1.100000' },
          { date: '2026-02-01', rate: '1.250000' },
        ],
      ],
    ]);

    expect(latestRateOnOrBefore(rates, 'USD', '2026-01-31')).toBe('1.100000');
    expect(latestRateOnOrBefore(rates, 'USD', '2026-02-28')).toBe('1.250000');
    expect(latestRateOnOrBefore(rates, 'USD', '2025-12-31')).toBeNull();

    const balances = new Map([
      ['bank', { balance: '2000.00', valuationAdjustments: '0.00' }],
      ['etf', { balance: '1100.00', valuationAdjustments: '110.00' }],
      ['cc', { balance: '-150.00', valuationAdjustments: '0.00' }],
      ['loan', { balance: '-10000.00', valuationAdjustments: '0.00' }],
    ]);

    const { point, accounts: snap } = summarizeNetWorthPoint('2026-01-31', accounts, balances, rates);
    expect(point).toEqual({
      date: '2026-01-31',
      netWorthEur: '-7150.00',
      assetsEur: '3000.00',
      liabilitiesEur: '10150.00',
      liquidEur: '2000.00',
      investmentsEur: '1000.00',
      creditCardsEur: '-150.00',
      loansEur: '-10000.00',
      unrealizedGainEur: '100.00',
      missingCurrencies: [],
    });
    expect(snap.find((a) => a.id === 'etf')).toMatchObject({
      balance: '1100.00',
      balanceEur: '1000.00',
      investedAmount: '990.00',
      unrealizedGain: '110.00',
    });
  });

  it('reports missingCurrencies and returns null EUR totals when a non-zero foreign balance lacks a rate', () => {
    const balances = new Map([
      ['bank', { balance: '500.00', valuationAdjustments: '0.00' }],
      ['etf', { balance: '250.00', valuationAdjustments: '0.00' }],
    ]);
    const { point } = summarizeNetWorthPoint('2026-01-31', accounts, balances, new Map());
    expect(point.netWorthEur).toBeNull();
    expect(point.assetsEur).toBeNull();
    expect(point.missingCurrencies).toEqual(['USD']);
  });
});
