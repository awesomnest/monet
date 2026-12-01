import { Decimal } from 'decimal.js';
import { balanceEffect, computeAmounts, MoneyError, parseMoney, parseRate, round2, toMoneyString } from './money.js';

const d = (v: string) => new Decimal(v);

describe('parseMoney', () => {
  it('accepts a decimal point or comma and up to 2 decimals', () => {
    expect(parseMoney('2.85').toFixed(2)).toBe('2.85');
    expect(parseMoney('1,5').toFixed(2)).toBe('1.50');
    expect(parseMoney(' 10 ').toFixed(2)).toBe('10.00');
  });

  it.each(['0', '0.00', '-1', '1.234', 'abc', '', '1e3', '1,2,3', '.5', '1.', '9999999999999'])(
    'rejects %j',
    (v) => {
      expect(() => parseMoney(v)).toThrow(MoneyError);
    },
  );

  it('rejects non-strings (a JSON number must never be accepted)', () => {
    expect(() => parseMoney(2.85 as unknown as string)).toThrow(MoneyError);
  });
});

describe('parseRate', () => {
  it('accepts up to 8 decimals and rejects zero or garbage', () => {
    expect(parseRate('1.08123456').toString()).toBe('1.08123456');
    expect(() => parseRate('0')).toThrow(MoneyError);
    expect(() => parseRate('1.123456789')).toThrow(MoneyError);
  });
});

describe('rounding', () => {
  it('rounds half up, never in binary floating point', () => {
    expect(round2(d('2.85366')).toFixed(2)).toBe('2.85');
    expect(round2(d('0.005')).toFixed(2)).toBe('0.01');
    expect(round2(d('1.005')).toFixed(2)).toBe('1.01'); // 1.005 is 1.00499999... in float
  });
});

describe('computeAmounts', () => {
  it('EUR payment from an EUR account: all three amounts are equal', () => {
    const r = computeAmounts({ amount: d('12.30'), currency: 'EUR', accountCurrency: 'EUR' });
    expect([r.amount, r.amountEur, r.accountAmount].map((x) => x.toFixed(2))).toEqual(['12.30', '12.30', '12.30']);
  });

  it('foreign payment charged in EUR: the charged amount is the true EUR cost (plan example)', () => {
    const r = computeAmounts({
      amount: d('10.00'),
      currency: 'USD',
      accountCurrency: 'EUR',
      accountAmount: d('9.12'),
      exchangeRate: d('1.0965'),
    });
    expect(r.accountAmount.toFixed(2)).toBe('9.12');
    expect(r.amountEur.toFixed(2)).toBe('9.12');
  });

  it('foreign payment from a foreign account needs a rate to report in EUR', () => {
    expect(() =>
      computeAmounts({ amount: d('250'), currency: 'CZK', accountCurrency: 'CZK' }),
    ).toThrow(MoneyError);
    const r = computeAmounts({ amount: d('250'), currency: 'CZK', accountCurrency: 'CZK', exchangeRate: d('25') });
    expect(r.amountEur.toFixed(2)).toBe('10.00');
    expect(r.accountAmount.toFixed(2)).toBe('250.00');
  });

  it('MANUAL mode: an explicit EUR value wins over the rate', () => {
    const r = computeAmounts({
      amount: d('250'),
      currency: 'CZK',
      accountCurrency: 'CZK',
      amountEur: d('9.80'),
      exchangeRate: d('25'),
    });
    expect(r.amountEur.toFixed(2)).toBe('9.80');
  });

  it('different currency than the account needs the charged amount', () => {
    expect(() => computeAmounts({ amount: d('10'), currency: 'USD', accountCurrency: 'EUR' })).toThrow(MoneyError);
  });
});

describe('balanceEffect', () => {
  const base = { accountId: 'A', toAccountId: null, accountAmount: d('10.00'), toAmount: null };

  it('income adds, expense subtracts, other accounts are unaffected', () => {
    expect(balanceEffect({ ...base, type: 'INCOME' }, 'A').toFixed(2)).toBe('10.00');
    expect(balanceEffect({ ...base, type: 'EXPENSE' }, 'A').toFixed(2)).toBe('-10.00');
    expect(balanceEffect({ ...base, type: 'INCOME' }, 'B').toFixed(2)).toBe('0.00');
  });

  it('a transfer takes accountAmount from the source and gives toAmount to the target', () => {
    const t = { type: 'TRANSFER' as const, accountId: 'A', toAccountId: 'B', accountAmount: d('100.00'), toAmount: d('99.50') };
    expect(balanceEffect(t, 'A').toFixed(2)).toBe('-100.00');
    expect(balanceEffect(t, 'B').toFixed(2)).toBe('99.50');
    expect(balanceEffect(t, 'C').toFixed(2)).toBe('0.00');
  });
});

describe('toMoneyString', () => {
  it('always has two decimals and no exponent', () => {
    expect(toMoneyString(d('5'))).toBe('5.00');
    expect(toMoneyString(d('0.1').plus(d('0.2')))).toBe('0.30');
  });
});
