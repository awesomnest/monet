import type { EventDateRule, EventRecurrence } from '../generated/prisma/client.js';

export interface EventRecurrenceRule {
  recurrence: EventRecurrence;
  dateRule: EventDateRule;
  recurrenceMonth: number | null;
  recurrenceDay: number | null;
  easterOffsetDays: number | null;
  leadDays: number;
}

export interface SeriesEventSnapshot extends EventRecurrenceRule {
  id: string;
  name: string;
  seriesId: string | null;
  startDate: string | null;
  endDate: string | null;
  occurrenceYear: number | null;
  occurrenceMonth: number | null;
}

export interface ComputedOccurrence {
  occurrenceYear: number;
  occurrenceMonth: number | null;
  targetDate: string;
  planningStartsOn: string;
  daysUntil: number;
  isInLeadWindow: boolean;
  suggestedName: string;
  suggestedStartDate: string;
  suggestedEndDate: string | null;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

export function parseIsoParts(iso: string): { year: number; month: number; day: number } {
  const [y, m, d] = iso.split('-').map(Number);
  return { year: y!, month: m!, day: d! };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function clampDay(year: number, month: number, day: number): number {
  return Math.min(Math.max(1, day), daysInMonth(year, month));
}

export function addCalendarDays(isoDate: string, deltaDays: number): string {
  const { year, month, day } = parseIsoParts(isoDate);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
  const a = parseIsoParts(fromIso);
  const b = parseIsoParts(toIso);
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Meeus/Jones/Butcher Anonymous Gregorian algorithm for Western Easter Sunday
 * (used for Slovak public holidays — Veľká noc). Valid for all Gregorian years.
 */
export function gregorianEasterSunday(year: number): { year: number; month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { year, month, day };
}

/**
 * Computes the target calendar date (YYYY-MM-DD) for a specific occurrence.
 */
export function computeOccurrenceDate(
  rule: EventRecurrenceRule,
  year: number,
  month?: number | null,
): string | null {
  if (rule.recurrence === 'NONE') return null;
  if (rule.recurrence === 'YEARLY') {
    if (rule.dateRule === 'EASTER') {
      const easter = gregorianEasterSunday(year);
      const baseIso = formatIsoDate(easter.year, easter.month, easter.day);
      return addCalendarDays(baseIso, rule.easterOffsetDays ?? 0);
    }
    const m = rule.recurrenceMonth ?? 1;
    const d = clampDay(year, m, rule.recurrenceDay ?? 1);
    return formatIsoDate(year, m, d);
  }
  // MONTHLY
  const m = month ?? 1;
  const d = clampDay(year, m, rule.recurrenceDay ?? 1);
  return formatIsoDate(year, m, d);
}

/**
 * Derives a clean next-occurrence name from the template/previous event name.
 * Examples:
 * - "Vianoce 2025" + YEARLY 2026 -> "Vianoce 2026"
 * - "Vianoce" + YEARLY 2026 -> "Vianoce 2026"
 * - "Nákup 2026-04" + MONTHLY 2026/5 -> "Nákup 2026-05"
 */
export function suggestOccurrenceName(
  sourceName: string,
  recurrence: EventRecurrence,
  occurrenceYear: number,
  occurrenceMonth: number | null,
): string {
  const trimmed = sourceName.trim();
  if (recurrence === 'MONTHLY' && occurrenceMonth !== null) {
    const label = `${occurrenceYear}-${pad2(occurrenceMonth)}`;
    if (/\b\d{4}-\d{2}\b/.test(trimmed)) {
      return trimmed.replace(/\b\d{4}-\d{2}\b/, label).slice(0, 100);
    }
    return `${trimmed} ${label}`.slice(0, 100);
  }
  const yearLabel = String(occurrenceYear);
  if (/\b(19|20)\d{2}\b/.test(trimmed)) {
    return trimmed.replace(/\b(19|20)\d{2}\b/, yearLabel).slice(0, 100);
  }
  return `${trimmed} ${yearLabel}`.slice(0, 100);
}

function durationDays(startDate: string | null, endDate: string | null): number | null {
  if (!startDate || !endDate) return null;
  const diff = diffCalendarDays(startDate, endDate);
  return diff >= 0 ? diff : null;
}

/**
 * Computes the upcoming target occurrence relative to `todayIso` (the earliest
 * occurrence whose targetDate >= todayIso).
 */
export function computeUpcomingOccurrence(
  source: SeriesEventSnapshot,
  todayIso: string,
): ComputedOccurrence | null {
  if (source.recurrence === 'NONE') return null;
  const today = parseIsoParts(todayIso);
  let occurrenceYear = today.year;
  let occurrenceMonth: number | null = source.recurrence === 'MONTHLY' ? today.month : null;
  let targetDate = computeOccurrenceDate(source, occurrenceYear, occurrenceMonth);
  if (!targetDate) return null;

  if (targetDate < todayIso) {
    if (source.recurrence === 'YEARLY') {
      occurrenceYear += 1;
    } else {
      occurrenceMonth = (occurrenceMonth ?? today.month) + 1;
      if (occurrenceMonth > 12) {
        occurrenceMonth = 1;
        occurrenceYear += 1;
      }
    }
    targetDate = computeOccurrenceDate(source, occurrenceYear, occurrenceMonth)!;
  }

  const planningStartsOn = addCalendarDays(targetDate, -source.leadDays);
  const daysUntil = diffCalendarDays(todayIso, targetDate);
  const isInLeadWindow = todayIso >= planningStartsOn && todayIso <= targetDate;
  const span = durationDays(source.startDate, source.endDate);
  const suggestedEndDate = span !== null ? addCalendarDays(targetDate, span) : null;

  return {
    occurrenceYear,
    occurrenceMonth,
    targetDate,
    planningStartsOn,
    daysUntil,
    isInLeadWindow,
    suggestedName: suggestOccurrenceName(source.name, source.recurrence, occurrenceYear, occurrenceMonth),
    suggestedStartDate: targetDate,
    suggestedEndDate,
  };
}

/**
 * Computes the strictly next occurrence AFTER the given source event's own
 * occurrence (or after `todayIso` if the source event has no occurrence year/date).
 */
export function computeFollowingOccurrence(
  source: SeriesEventSnapshot,
  todayIso: string,
): ComputedOccurrence | null {
  if (source.recurrence === 'NONE') return null;

  const baseYear =
    source.occurrenceYear ??
    (source.startDate ? parseIsoParts(source.startDate).year : null);
  const baseMonth =
    source.occurrenceMonth ??
    (source.startDate ? parseIsoParts(source.startDate).month : null);

  if (baseYear === null) {
    return computeUpcomingOccurrence(source, todayIso);
  }

  let nextYear = baseYear;
  let nextMonth: number | null = null;
  if (source.recurrence === 'YEARLY') {
    nextYear = baseYear + 1;
  } else {
    const startM = baseMonth ?? parseIsoParts(todayIso).month;
    nextMonth = startM + 1;
    if (nextMonth > 12) {
      nextMonth = 1;
      nextYear = baseYear + 1;
    }
  }

  const targetDate = computeOccurrenceDate(source, nextYear, nextMonth);
  if (!targetDate) return null;
  const planningStartsOn = addCalendarDays(targetDate, -source.leadDays);
  const daysUntil = diffCalendarDays(todayIso, targetDate);
  const isInLeadWindow = todayIso >= planningStartsOn && todayIso <= targetDate;
  const span = durationDays(source.startDate, source.endDate);
  const suggestedEndDate = span !== null ? addCalendarDays(targetDate, span) : null;

  return {
    occurrenceYear: nextYear,
    occurrenceMonth: nextMonth,
    targetDate,
    planningStartsOn,
    daysUntil,
    isInLeadWindow,
    suggestedName: suggestOccurrenceName(source.name, source.recurrence, nextYear, nextMonth),
    suggestedStartDate: targetDate,
    suggestedEndDate,
  };
}
