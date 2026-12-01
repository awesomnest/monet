import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  computeFollowingOccurrence,
  computeOccurrenceDate,
  computeUpcomingOccurrence,
  gregorianEasterSunday,
  suggestOccurrenceName,
} from './event-recurrence.js';

describe('event-recurrence', () => {
  it('computes exact Gregorian Easter Sunday dates (Veľká noc) across 2024-2030', () => {
    expect(gregorianEasterSunday(2024)).toEqual({ year: 2024, month: 3, day: 31 });
    expect(gregorianEasterSunday(2025)).toEqual({ year: 2025, month: 4, day: 20 });
    expect(gregorianEasterSunday(2026)).toEqual({ year: 2026, month: 4, day: 5 });
    expect(gregorianEasterSunday(2027)).toEqual({ year: 2027, month: 3, day: 28 });
    expect(gregorianEasterSunday(2028)).toEqual({ year: 2028, month: 4, day: 16 });
    expect(gregorianEasterSunday(2029)).toEqual({ year: 2029, month: 4, day: 1 });
    expect(gregorianEasterSunday(2030)).toEqual({ year: 2030, month: 4, day: 21 });
  });

  it('computes Easter with offset days (e.g. Good Friday -2, Easter Monday +1)', () => {
    expect(
      computeOccurrenceDate(
        {
          recurrence: 'YEARLY',
          dateRule: 'EASTER',
          recurrenceMonth: null,
          recurrenceDay: null,
          easterOffsetDays: -2,
          leadDays: 21,
        },
        2026,
      ),
    ).toBe('2026-04-03');
    expect(
      computeOccurrenceDate(
        {
          recurrence: 'YEARLY',
          dateRule: 'EASTER',
          recurrenceMonth: null,
          recurrenceDay: null,
          easterOffsetDays: 1,
          leadDays: 21,
        },
        2026,
      ),
    ).toBe('2026-04-06');
  });

  it('clamps leap day and 31st-day recurrences cleanly', () => {
    expect(
      computeOccurrenceDate(
        {
          recurrence: 'YEARLY',
          dateRule: 'FIXED_DATE',
          recurrenceMonth: 2,
          recurrenceDay: 29,
          easterOffsetDays: null,
          leadDays: 14,
        },
        2025,
      ),
    ).toBe('2025-02-28');
    expect(
      computeOccurrenceDate(
        {
          recurrence: 'MONTHLY',
          dateRule: 'FIXED_DATE',
          recurrenceMonth: null,
          recurrenceDay: 31,
          easterOffsetDays: null,
          leadDays: 5,
        },
        2026,
        4,
      ),
    ).toBe('2026-04-30');
  });

  it('detects Christmas lead-time planning window 45 days before Dec 24', () => {
    const christmas = {
      id: 'ev-1',
      name: 'Vianoce 2025',
      seriesId: 'ser-1',
      startDate: '2025-12-24',
      endDate: '2025-12-26',
      recurrence: 'YEARLY' as const,
      dateRule: 'FIXED_DATE' as const,
      recurrenceMonth: 12,
      recurrenceDay: 24,
      easterOffsetDays: null,
      leadDays: 45,
      occurrenceYear: 2025,
      occurrenceMonth: null,
    };

    const inNov = computeUpcomingOccurrence(christmas, '2026-11-15');
    expect(inNov).toMatchObject({
      occurrenceYear: 2026,
      occurrenceMonth: null,
      targetDate: '2026-12-24',
      planningStartsOn: addCalendarDays('2026-12-24', -45),
      daysUntil: 39,
      isInLeadWindow: true,
      suggestedName: 'Vianoce 2026',
      suggestedStartDate: '2026-12-24',
      suggestedEndDate: '2026-12-26',
    });

    const inAug = computeUpcomingOccurrence(christmas, '2026-08-01');
    expect(inAug?.isInLeadWindow).toBe(false);
    expect(inAug?.daysUntil).toBe(145);
  });

  it('advances strictly to the following occurrence after an existing event year or month', () => {
    const easter2026 = {
      id: 'ev-e',
      name: 'Veľká noc 2026',
      seriesId: 'ser-e',
      startDate: '2026-04-05',
      endDate: '2026-04-06',
      recurrence: 'YEARLY' as const,
      dateRule: 'EASTER' as const,
      recurrenceMonth: null,
      recurrenceDay: null,
      easterOffsetDays: 0,
      leadDays: 21,
      occurrenceYear: 2026,
      occurrenceMonth: null,
    };
    const next = computeFollowingOccurrence(easter2026, '2026-03-10');
    expect(next).toMatchObject({
      occurrenceYear: 2027,
      targetDate: '2027-03-28',
      suggestedName: 'Veľká noc 2027',
      suggestedStartDate: '2027-03-28',
      suggestedEndDate: '2027-03-29',
    });

    const decMonthly = {
      id: 'ev-m',
      name: 'Mesačný nákup 2026-12',
      seriesId: 'ser-m',
      startDate: '2026-12-15',
      endDate: null,
      recurrence: 'MONTHLY' as const,
      dateRule: 'FIXED_DATE' as const,
      recurrenceMonth: null,
      recurrenceDay: 15,
      easterOffsetDays: null,
      leadDays: 7,
      occurrenceYear: 2026,
      occurrenceMonth: 12,
    };
    const janNext = computeFollowingOccurrence(decMonthly, '2026-12-01');
    expect(janNext).toMatchObject({
      occurrenceYear: 2027,
      occurrenceMonth: 1,
      targetDate: '2027-01-15',
      suggestedName: 'Mesačný nákup 2027-01',
    });
  });

  it('suggests clean names whether or not a year already appears', () => {
    expect(suggestOccurrenceName('Vianoce', 'YEARLY', 2026, null)).toBe('Vianoce 2026');
    expect(suggestOccurrenceName('Narodeniny torta 2025', 'YEARLY', 2026, null)).toBe('Narodeniny torta 2026');
    expect(suggestOccurrenceName('Domácnosť', 'MONTHLY', 2026, 4)).toBe('Domácnosť 2026-04');
  });
});
