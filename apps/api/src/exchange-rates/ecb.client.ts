import { parse } from 'csv-parse/sync';
import { parseCalendarDate } from '../common/calendar-date.js';
import type { Currency } from '../generated/prisma/enums.js';
import type { Prisma } from '../generated/prisma/client.js';
import { parseRate } from '../transactions/money.js';

export const ECB_CURRENCIES = [
  'USD',
  'CZK',
  'PLN',
  'HUF',
] as const satisfies readonly Currency[];
const SUPPORTED = new Set<string>(ECB_CURRENCIES);
const OFFLINE_CODES = new Set(['EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH']);

export class EcbOfflineError extends Error {}

export async function fetchEcbRates(
  startDate?: Date,
  signal?: AbortSignal,
): Promise<Prisma.ExchangeRateCreateManyInput[]> {
  const url = new URL(
    `https://data-api.ecb.europa.eu/service/data/EXR/D.${ECB_CURRENCIES.join('+')}.EUR.SP00.A`,
  );
  url.search = new URLSearchParams({
    format: 'csvdata',
    detail: 'dataonly',
  }).toString();
  if (startDate)
    url.searchParams.set('startPeriod', startDate.toISOString().slice(0, 10));

  const deadline = AbortSignal.timeout(30_000);
  let response: Response;
  try {
    response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      redirect: 'error',
    });
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    const errors: unknown[] = cause instanceof AggregateError ? cause.errors : [cause];
    if (errors.length && errors.every((entry) => entry instanceof Error &&
      OFFLINE_CODES.has((entry as NodeJS.ErrnoException).code ?? ''))) {
      throw new EcbOfflineError('ECB is unreachable');
    }
    throw error;
  }
  if (!response.ok)
    throw new Error(`ECB rate download returned HTTP ${response.status}`);

  const rows = parse<Record<string, string>>(await response.text(), {
    columns: true,
    bom: true,
    skip_empty_lines: true,
  });
  const rates: Prisma.ExchangeRateCreateManyInput[] = [];
  for (const row of rows) {
    const date = parseCalendarDate(row.TIME_PERIOD);
    if (
      !SUPPORTED.has(row.CURRENCY) ||
      row.CURRENCY_DENOM !== 'EUR' ||
      !date ||
      row.OBS_VALUE === undefined
    ) {
      throw new Error('Invalid ECB rate data');
    }
    // The ECB archive also includes publication dates without an observation.
    if (row.OBS_VALUE === '') continue;
    rates.push({
      currency: row.CURRENCY as Currency,
      rateDate: date,
      rate: parseRate(row.OBS_VALUE).toString(),
      source: 'ECB',
    });
  }
  if (!rates.length)
    throw new Error('ECB response contained no exchange rates');
  return rates;
}
