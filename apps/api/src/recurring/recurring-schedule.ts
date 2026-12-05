import type { RecurringFrequency } from '../generated/prisma/enums.js';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function parseIsoParts(iso: string): { year: number; month: number; day: number } {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return { year: y!, month: m!, day: d! };
}

export function formatIsoParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

export function addDaysIso(iso: string, days: number): string {
  const { year, month, day } = parseIsoParts(iso);
  const dt = new Date(Date.UTC(year, month - 1, day + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Advances a calendar ISO date (`YYYY-MM-DD`) by one cadence step, clamping end-of-month
 * anchor days (e.g. day 31 -> Feb 28/29 -> Mar 31) and leap-year Feb 29 cleanly.
 */
export function advanceRecurringDate(
  currentIso: string,
  frequency: RecurringFrequency,
  interval = 1,
  anchorDayOfMonth?: number | null,
): string {
  const step = Math.max(1, Math.trunc(interval));
  if (frequency === 'WEEKLY') {
    return addDaysIso(currentIso, 7 * step);
  }
  const { year, month, day } = parseIsoParts(currentIso);
  const anchor = anchorDayOfMonth && anchorDayOfMonth >= 1 && anchorDayOfMonth <= 31 ? anchorDayOfMonth : day;
  const monthsToAdd = frequency === 'MONTHLY' ? step : frequency === 'QUARTERLY' ? 3 * step : 12 * step;
  const totalZeroMonths = year * 12 + (month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalZeroMonths / 12);
  const targetMonth = (totalZeroMonths % 12) + 1;
  const clampedDay = Math.min(anchor, daysInMonth(targetYear, targetMonth));
  return formatIsoParts(targetYear, targetMonth, clampedDay);
}

/**
 * Expands scheduled occurrence dates for a rule inside `[fromIso, toIso]` inclusive.
 * Caps iterations to prevent runaway loops on invalid intervals.
 */
export function expandOccurrencesInRange(
  params: {
    nextRunOn: string;
    endOn?: string | null;
    frequency: RecurringFrequency;
    interval: number;
    dayOfMonth?: number | null;
  },
  fromIso: string,
  toIso: string,
  maxOccurrences = 120,
): string[] {
  const out: string[] = [];
  let cursor = params.nextRunOn.slice(0, 10);
  const endLimit = params.endOn && params.endOn < toIso ? params.endOn.slice(0, 10) : toIso;
  let guard = 0;

  while (cursor <= endLimit && guard < maxOccurrences) {
    if (cursor >= fromIso) out.push(cursor);
    const next = advanceRecurringDate(cursor, params.frequency, params.interval, params.dayOfMonth);
    if (next <= cursor) break;
    cursor = next;
    guard += 1;
  }
  return out;
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}
