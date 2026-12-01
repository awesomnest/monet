import { Decimal } from 'decimal.js';

/**
 * Money rules (plan sections 9 and 10). Pure functions, no database, no floating point.
 * Amounts are decimal strings on the API and Decimal here, always rounded half-up to 2 places.
 */

export const CURRENCIES = ['EUR', 'USD', 'CZK', 'PLN', 'HUF'] as const;
export type CurrencyCode = (typeof CURRENCIES)[number];

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const MONEY_RE = /^\d{1,12}([.,]\d{1,2})?$/;
const RATE_RE = /^\d{1,10}([.,]\d{1,8})?$/;

/** Parses a positive money string. Accepts a decimal comma or point (plan section 27). */
export function parseMoney(input: string): Decimal {
  if (typeof input !== 'string' || !MONEY_RE.test(input.trim())) throw new MoneyError('amount');
  const value = new Decimal(input.trim().replace(',', '.'));
  if (value.lte(0)) throw new MoneyError('amount');
  return value;
}

export function parseRate(input: string): Decimal {
  if (typeof input !== 'string' || !RATE_RE.test(input.trim())) throw new MoneyError('rate');
  const value = new Decimal(input.trim().replace(',', '.'));
  if (value.lte(0)) throw new MoneyError('rate');
  return value;
}

export class MoneyError extends Error {
  constructor(public readonly field: string) {
    super(`Invalid ${field}`);
  }
}

export const round2 = (d: Decimal): Decimal => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/** Convert to the positive NUMERIC(14,2) reporting amount stored by the ledger. */
export function eurAtRate(amount: Decimal, rate: Decimal): Decimal {
  const eur = round2(amount.div(rate));
  if (eur.lte(0) || eur.gte('1000000000000')) throw new MoneyError('amountEur');
  return eur;
}

export interface Amounts {
  amount: Decimal;
  amountEur: Decimal;
  accountAmount: Decimal;
  exchangeRate: Decimal | null;
}

export interface AmountInput {
  amount: Decimal;
  currency: CurrencyCode;
  accountCurrency: CurrencyCode;
  /** Units of `currency` per 1 EUR (ECB convention). Required when currency is not EUR. */
  exchangeRate?: Decimal | null;
  /** What the bank charged, in the account currency. Needed when the currencies differ. */
  accountAmount?: Decimal | null;
  /** Direct EUR value (MANUAL mode). */
  amountEur?: Decimal | null;
}

/**
 * Works out `amount_eur` and `account_amount` for one side of a transaction.
 * Rules, in order:
 *  - Same currency as the account: account_amount equals amount.
 *  - Different currency: the caller must say what the account was charged (account_amount).
 *  - EUR reporting amount: amount itself for EUR, the explicit amountEur if given,
 *    else amount / rate. The rate is units of foreign currency per EUR.
 */
export function computeAmounts(input: AmountInput): Amounts {
  const { amount, currency, accountCurrency } = input;
  const rate = input.exchangeRate ?? null;

  let accountAmount: Decimal;
  if (currency === accountCurrency) {
    accountAmount = amount;
  } else if (input.accountAmount) {
    accountAmount = input.accountAmount;
  } else {
    throw new MoneyError('accountAmount');
  }

  let amountEur: Decimal;
  if (currency === 'EUR') {
    amountEur = amount;
  } else if (input.amountEur) {
    amountEur = input.amountEur;
  } else if (accountCurrency === 'EUR') {
    // The account was charged in EUR: that is the true EUR cost, whatever the rate says.
    amountEur = accountAmount;
  } else if (rate) {
    amountEur = eurAtRate(amount, rate);
  } else {
    throw new MoneyError('exchangeRate');
  }

  return {
    amount: round2(amount),
    amountEur: round2(amountEur),
    accountAmount: round2(accountAmount),
    exchangeRate: rate,
  };
}

export type TxKind = 'INCOME' | 'EXPENSE' | 'TRANSFER';

/** Effect of one transaction on one account's balance, in that account's currency. */
export function balanceEffect(
  tx: { type: TxKind; accountId: string; toAccountId: string | null; accountAmount: Decimal; toAmount: Decimal | null },
  accountId: string,
): Decimal {
  if (tx.type === 'INCOME') return tx.accountId === accountId ? tx.accountAmount : new Decimal(0);
  if (tx.type === 'EXPENSE') return tx.accountId === accountId ? tx.accountAmount.neg() : new Decimal(0);
  if (tx.accountId === accountId) return tx.accountAmount.neg();
  if (tx.toAccountId === accountId && tx.toAmount) return tx.toAmount;
  return new Decimal(0);
}

export const toMoneyString = (d: Decimal | { toString(): string }): string => new Decimal(d.toString()).toFixed(2);
