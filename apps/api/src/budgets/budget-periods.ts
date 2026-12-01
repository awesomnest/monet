import { BadRequestException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { parseCalendarDate } from '../common/calendar-date.js';
import type { BudgetCadence } from '../generated/prisma/enums.js';
import { bratislavaToday, monthPeriod, shiftMonth } from '../reporting/reporting.dto.js';

export const BUDGET_CADENCES: readonly BudgetCadence[] = [
  'DAILY',
  'WEEKLY',
  'MONTHLY',
  'YEARLY',
] as const;

const DAY_MS = 86_400_000;
const ISO_WEEK_PATTERN = /^(?!0000)(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/;
const MONTH_PATTERN = /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/;
const YEAR_PATTERN = /^(?!0000)\d{4}$/;

export interface ResolvedBudgetPeriod {
  cadence: BudgetCadence;
  period: string;
  startsOn: string;
  startsOnDate: Date;
  from: string;
  to: string;
  totalDays: number;
}

export interface BudgetPace {
  elapsedDays: number;
  totalDays: number;
  elapsedPct: string;
}

function toIsoDate(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10);
}

function utcMsFromIso(iso: string): number {
  return Date.parse(`${iso}T00:00:00.000Z`);
}

function isoDow(utcMs: number): number {
  const d = new Date(utcMs).getUTCDay();
  return d === 0 ? 7 : d;
}

function isoWeek1MondayMs(isoYear: number): number {
  const jan4 = Date.UTC(isoYear, 0, 4);
  return jan4 - (isoDow(jan4) - 1) * DAY_MS;
}

export function isoWeekForDate(isoDate: string): { period: string; monday: string; sunday: string } {
  const ms = utcMsFromIso(isoDate);
  const dow = isoDow(ms);
  const mondayMs = ms - (dow - 1) * DAY_MS;
  const thursdayMs = mondayMs + 3 * DAY_MS;
  const isoYear = new Date(thursdayMs).getUTCFullYear();
  const week1Mon = isoWeek1MondayMs(isoYear);
  const weekNum = Math.round((mondayMs - week1Mon) / (7 * DAY_MS)) + 1;
  return {
    period: `${String(isoYear).padStart(4, '0')}-W${String(weekNum).padStart(2, '0')}`,
    monday: toIsoDate(mondayMs),
    sunday: toIsoDate(mondayMs + 6 * DAY_MS),
  };
}

export function currentPeriodFor(cadence: BudgetCadence, today = bratislavaToday()): string {
  switch (cadence) {
    case 'DAILY':
      return today;
    case 'WEEKLY':
      return isoWeekForDate(today).period;
    case 'MONTHLY':
      return today.slice(0, 7);
    case 'YEARLY':
      return today.slice(0, 4);
  }
}

export function parseBudgetPeriod(
  cadence: BudgetCadence,
  raw?: string,
  today = bratislavaToday(),
): ResolvedBudgetPeriod {
  const value = raw ?? currentPeriodFor(cadence, today);
  if (cadence === 'DAILY') {
    const date = parseCalendarDate(value);
    if (!date) {
      throw new BadRequestException({ error: 'INVALID_BUDGET_PERIOD', message: 'Invalid daily budget period' });
    }
    return {
      cadence,
      period: value,
      startsOn: value,
      startsOnDate: date,
      from: value,
      to: value,
      totalDays: 1,
    };
  }

  if (cadence === 'WEEKLY') {
    const match = ISO_WEEK_PATTERN.exec(value);
    if (!match) {
      throw new BadRequestException({ error: 'INVALID_BUDGET_PERIOD', message: 'Invalid weekly budget period' });
    }
    const isoYear = Number(match[1]);
    const weekNum = Number(match[2]);
    const mondayMs = isoWeek1MondayMs(isoYear) + (weekNum - 1) * 7 * DAY_MS;
    const thursdayMs = mondayMs + 3 * DAY_MS;
    if (new Date(thursdayMs).getUTCFullYear() !== isoYear) {
      throw new BadRequestException({ error: 'INVALID_BUDGET_PERIOD', message: 'ISO week does not exist in this year' });
    }
    const monday = toIsoDate(mondayMs);
    const sunday = toIsoDate(mondayMs + 6 * DAY_MS);
    return {
      cadence,
      period: value,
      startsOn: monday,
      startsOnDate: new Date(`${monday}T00:00:00.000Z`),
      from: monday,
      to: sunday,
      totalDays: 7,
    };
  }

  if (cadence === 'MONTHLY') {
    if (!MONTH_PATTERN.test(value)) {
      throw new BadRequestException({ error: 'INVALID_BUDGET_PERIOD', message: 'Invalid monthly budget period' });
    }
    const bounds = monthPeriod(value);
    const totalDays = Math.round((utcMsFromIso(bounds.to) - utcMsFromIso(bounds.from)) / DAY_MS) + 1;
    return {
      cadence,
      period: value,
      startsOn: bounds.from,
      startsOnDate: new Date(`${bounds.from}T00:00:00.000Z`),
      from: bounds.from,
      to: bounds.to,
      totalDays,
    };
  }

  if (!YEAR_PATTERN.test(value)) {
    throw new BadRequestException({ error: 'INVALID_BUDGET_PERIOD', message: 'Invalid yearly budget period' });
  }
  const from = `${value}-01-01`;
  const to = `${value}-12-31`;
  const totalDays = Math.round((utcMsFromIso(to) - utcMsFromIso(from)) / DAY_MS) + 1;
  return {
    cadence,
    period: value,
    startsOn: from,
    startsOnDate: new Date(`${from}T00:00:00.000Z`),
    from,
    to,
    totalDays,
  };
}

export function periodFromStartDate(cadence: BudgetCadence, date: Date): string {
  const iso = date.toISOString().slice(0, 10);
  switch (cadence) {
    case 'DAILY':
      return iso;
    case 'WEEKLY':
      return isoWeekForDate(iso).period;
    case 'MONTHLY':
      return iso.slice(0, 7);
    case 'YEARLY':
      return iso.slice(0, 4);
  }
}

export function shiftBudgetPeriod(cadence: BudgetCadence, period: string, delta: number): string {
  const resolved = parseBudgetPeriod(cadence, period);
  if (delta === 0) return resolved.period;
  if (cadence === 'DAILY') {
    return toIsoDate(utcMsFromIso(resolved.startsOn) + delta * DAY_MS);
  }
  if (cadence === 'WEEKLY') {
    return isoWeekForDate(toIsoDate(utcMsFromIso(resolved.startsOn) + delta * 7 * DAY_MS)).period;
  }
  if (cadence === 'MONTHLY') {
    return shiftMonth(resolved.period, delta);
  }
  const nextYear = Number(resolved.period) + delta;
  if (nextYear < 1 || nextYear > 9999) {
    throw new BadRequestException({ error: 'INVALID_BUDGET_PERIOD', message: 'Year out of range' });
  }
  return String(nextYear).padStart(4, '0');
}

export function computeBudgetPace(
  resolved: ResolvedBudgetPeriod,
  today = bratislavaToday(),
): BudgetPace {
  const { from, to, totalDays } = resolved;
  if (today < from) {
    return { elapsedDays: 0, totalDays, elapsedPct: '0.0' };
  }
  if (today > to) {
    return { elapsedDays: totalDays, totalDays, elapsedPct: '100.0' };
  }
  const elapsedDays = Math.min(
    totalDays,
    Math.max(1, Math.round((utcMsFromIso(today) - utcMsFromIso(from)) / DAY_MS) + 1),
  );
  const elapsedPct = new Decimal(elapsedDays).div(totalDays).times(100).toFixed(1);
  return { elapsedDays, totalDays, elapsedPct };
}
