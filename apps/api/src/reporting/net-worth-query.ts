import { Decimal } from 'decimal.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AccountType, Currency } from '../generated/prisma/enums.js';
import { round2, toMoneyString } from '../transactions/money.js';

export interface NetWorthAccountMeta {
  id: string;
  name: string;
  type: AccountType;
  currency: Currency;
  archived: boolean;
  loan: {
    lenderName: string | null;
    originalPrincipal: string | null;
    interestRatePct: string | null;
    maturityDate: string | null;
    monthlyPayment: string | null;
  } | null;
}

export interface AccountDateBalanceRow {
  date: string;
  accountId: string;
  balance: string;
  valuationAdjustments: string;
}

export interface NetWorthAccountSnapshot {
  id: string;
  name: string;
  type: AccountType;
  currency: Currency;
  archived: boolean;
  balance: string;
  balanceEur: string | null;
  investedAmount: string | null;
  unrealizedGain: string | null;
  loan: NetWorthAccountMeta['loan'];
}

export interface NetWorthPoint {
  date: string;
  netWorthEur: string | null;
  assetsEur: string | null;
  liabilitiesEur: string | null;
  liquidEur: string | null;
  investmentsEur: string | null;
  creditCardsEur: string | null;
  loansEur: string | null;
  unrealizedGainEur: string | null;
  missingCurrencies: Currency[];
}

export interface NetWorthSeriesPoint extends NetWorthPoint {
  month: string;
}

export interface NetWorthCurrentSnapshot extends NetWorthPoint {
  accounts: NetWorthAccountSnapshot[];
}

export interface NetWorthReport {
  period: { from: string; to: string };
  current: NetWorthCurrentSnapshot;
  series: NetWorthSeriesPoint[];
}

export interface CurrencyRateEntry {
  date: string;
  rate: string;
}

/**
 * Computes derived account balances and cumulative valuation adjustments across
 * multiple dates in a single SQL query. Dates before an account's opening_date
 * yield 0.00 so newly created accounts do not retroactively alter earlier months.
 */
export async function accountBalancesAtDates(
  db: Prisma.TransactionClient,
  accountIds: string[],
  dates: string[],
): Promise<AccountDateBalanceRow[]> {
  if (!accountIds.length || !dates.length) return [];
  const uniqueSortedDates = [...new Set(dates)].sort();
  const maxDate = uniqueSortedDates[uniqueSortedDates.length - 1]!;

  return db.$queryRaw<AccountDateBalanceRow[]>`
    WITH dates AS (
      SELECT d::date AS as_of
      FROM unnest(${uniqueSortedDates}::date[]) AS d
    ),
    target_accounts AS (
      SELECT a.id, a.opening_date, a.opening_balance
      FROM accounts a
      WHERE a.id = ANY(${accountIds}::uuid[])
    ),
    tx_effects AS (
      SELECT a.id AS account_id,
             t.occurred_on,
             CASE
               WHEN t.type = 'INCOME' AND t.account_id = a.id THEN t.account_amount
               WHEN t.type IN ('EXPENSE', 'TRANSFER') AND t.account_id = a.id THEN -t.account_amount
               WHEN t.type = 'TRANSFER' AND t.to_account_id = a.id THEN t.to_amount
               ELSE 0
             END AS amount
      FROM target_accounts a
      JOIN transactions t
        ON (t.account_id = a.id OR t.to_account_id = a.id)
       AND t.deleted_at IS NULL
       AND t.affects_balance
       AND t.occurred_on >= a.opening_date
       AND t.occurred_on <= ${maxDate}::date
    ),
    adj_effects AS (
      SELECT j.account_id,
             j.occurred_on,
             j.amount,
             CASE WHEN j.kind = 'VALUATION' THEN j.amount ELSE 0 END AS valuation_amount
      FROM target_accounts a
      JOIN balance_adjustments j
        ON j.account_id = a.id
       AND j.occurred_on >= a.opening_date
       AND j.occurred_on <= ${maxDate}::date
    )
    SELECT to_char(d.as_of, 'YYYY-MM-DD') AS date,
           a.id::text AS "accountId",
           CASE
             WHEN d.as_of < a.opening_date THEN '0.00'
             ELSE (
               a.opening_balance
               + COALESCE((SELECT SUM(tx.amount) FROM tx_effects tx WHERE tx.account_id = a.id AND tx.occurred_on <= d.as_of), 0)
               + COALESCE((SELECT SUM(adj.amount) FROM adj_effects adj WHERE adj.account_id = a.id AND adj.occurred_on <= d.as_of), 0)
             )::numeric(40, 2)::text
           END AS balance,
           CASE
             WHEN d.as_of < a.opening_date THEN '0.00'
             ELSE COALESCE((SELECT SUM(adj.valuation_amount) FROM adj_effects adj WHERE adj.account_id = a.id AND adj.occurred_on <= d.as_of), 0)::numeric(40, 2)::text
           END AS "valuationAdjustments"
    FROM dates d
    CROSS JOIN target_accounts a
    ORDER BY d.as_of, a.id
  `;
}

export function latestRateOnOrBefore(
  ratesByCurrency: Map<Currency, CurrencyRateEntry[]>,
  currency: Currency,
  date: string,
): string | null {
  const entries = ratesByCurrency.get(currency);
  if (!entries?.length) return null;
  let low = 0;
  let high = entries.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (entries[mid]!.date <= date) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found >= 0 ? entries[found]!.rate : null;
}

export function summarizeNetWorthPoint(
  date: string,
  accounts: NetWorthAccountMeta[],
  byAccount: Map<string, { balance: string; valuationAdjustments: string }>,
  ratesByCurrency: Map<Currency, CurrencyRateEntry[]>,
): { point: NetWorthPoint; accounts: NetWorthAccountSnapshot[] } {
  const missing = new Set<Currency>();
  let assets = new Decimal(0);
  let liabilities = new Decimal(0);
  let netWorth = new Decimal(0);
  let liquid = new Decimal(0);
  let investments = new Decimal(0);
  let creditCards = new Decimal(0);
  let loans = new Decimal(0);
  let unrealizedGainEur = new Decimal(0);

  const accountSnapshots: NetWorthAccountSnapshot[] = [];

  for (const account of accounts) {
    const row = byAccount.get(account.id);
    const rawBalance = new Decimal(row?.balance ?? '0.00');
    const rawValuation = new Decimal(row?.valuationAdjustments ?? '0.00');

    let balanceEur: Decimal | null;
    if (account.currency === 'EUR') {
      balanceEur = round2(rawBalance);
    } else if (rawBalance.isZero()) {
      balanceEur = new Decimal(0);
    } else {
      const rate = latestRateOnOrBefore(ratesByCurrency, account.currency, date);
      if (rate) {
        balanceEur = round2(rawBalance.div(rate));
      } else {
        missing.add(account.currency);
        balanceEur = null;
      }
    }

    const isInvestment = account.type === 'INVESTMENT';
    const unrealizedGain = isInvestment ? toMoneyString(rawValuation) : null;
    const investedAmount = isInvestment ? toMoneyString(rawBalance.minus(rawValuation)) : null;

    if (isInvestment && !rawValuation.isZero()) {
      if (account.currency === 'EUR') {
        unrealizedGainEur = unrealizedGainEur.plus(round2(rawValuation));
      } else {
        const rate = latestRateOnOrBefore(ratesByCurrency, account.currency, date);
        if (rate) {
          unrealizedGainEur = unrealizedGainEur.plus(round2(rawValuation.div(rate)));
        } else {
          missing.add(account.currency);
        }
      }
    }

    if (balanceEur !== null) {
      if (balanceEur.greaterThanOrEqualTo(0)) {
        assets = assets.plus(balanceEur);
      } else {
        liabilities = liabilities.plus(balanceEur.abs());
      }
      netWorth = netWorth.plus(balanceEur);

      if (account.type === 'BANK' || account.type === 'CASH' || account.type === 'SAVINGS') {
        liquid = liquid.plus(balanceEur);
      } else if (account.type === 'INVESTMENT') {
        investments = investments.plus(balanceEur);
      } else if (account.type === 'CREDIT_CARD') {
        creditCards = creditCards.plus(balanceEur);
      } else if (account.type === 'LOAN') {
        loans = loans.plus(balanceEur);
      }
    }

    accountSnapshots.push({
      id: account.id,
      name: account.name,
      type: account.type,
      currency: account.currency,
      archived: account.archived,
      balance: toMoneyString(rawBalance),
      balanceEur: balanceEur === null ? null : toMoneyString(balanceEur),
      investedAmount,
      unrealizedGain,
      loan: account.loan,
    });
  }

  const missingCurrencies = [...missing].sort();
  const hasMissing = missingCurrencies.length > 0;

  return {
    point: {
      date,
      netWorthEur: hasMissing ? null : toMoneyString(netWorth),
      assetsEur: hasMissing ? null : toMoneyString(assets),
      liabilitiesEur: hasMissing ? null : toMoneyString(liabilities),
      liquidEur: hasMissing ? null : toMoneyString(liquid),
      investmentsEur: hasMissing ? null : toMoneyString(investments),
      creditCardsEur: hasMissing ? null : toMoneyString(creditCards),
      loansEur: hasMissing ? null : toMoneyString(loans),
      unrealizedGainEur: hasMissing ? null : toMoneyString(unrealizedGainEur),
      missingCurrencies,
    },
    accounts: accountSnapshots,
  };
}
