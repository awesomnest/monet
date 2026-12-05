import { describe, expect, it } from 'vitest';
import { addDaysIso, advanceRecurringDate, diffCalendarDays, expandOccurrencesInRange } from './recurring-schedule.js';

describe('recurring-schedule', () => {
  it('advances weekly schedules accurately', () => {
    expect(advanceRecurringDate('2026-04-01', 'WEEKLY', 1)).toBe('2026-04-08');
    expect(advanceRecurringDate('2026-04-01', 'WEEKLY', 2)).toBe('2026-04-15');
  });

  it('clamps monthly end-of-month anchor days and restores on longer months', () => {
    expect(advanceRecurringDate('2026-01-31', 'MONTHLY', 1, 31)).toBe('2026-02-28');
    expect(advanceRecurringDate('2026-02-28', 'MONTHLY', 1, 31)).toBe('2026-03-31');
    expect(advanceRecurringDate('2028-01-31', 'MONTHLY', 1, 31)).toBe('2028-02-29');
  });

  it('advances quarterly and yearly schedules including leap day', () => {
    expect(advanceRecurringDate('2026-01-15', 'QUARTERLY', 1, 15)).toBe('2026-04-15');
    expect(advanceRecurringDate('2024-02-29', 'YEARLY', 1, 29)).toBe('2025-02-28');
    expect(advanceRecurringDate('2027-02-28', 'YEARLY', 1, 29)).toBe('2028-02-29');
  });

  it('expands occurrences within a date range respecting endOn', () => {
    const dates = expandOccurrencesInRange(
      { nextRunOn: '2026-04-05', endOn: '2026-06-10', frequency: 'MONTHLY', interval: 1, dayOfMonth: 5 },
      '2026-04-01',
      '2026-08-31',
    );
    expect(dates).toEqual(['2026-04-05', '2026-05-05', '2026-06-05']);
    expect(addDaysIso('2026-04-05', 3)).toBe('2026-04-08');
    expect(diffCalendarDays('2026-04-05', '2026-04-08')).toBe(3);
  });
});
