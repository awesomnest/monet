import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  computeBudgetPace,
  currentPeriodFor,
  isoWeekForDate,
  parseBudgetPeriod,
  periodFromStartDate,
  shiftBudgetPeriod,
} from './budget-periods.js';

describe('budget-periods', () => {
  it('resolves daily, weekly, monthly, and yearly periods accurately', () => {
    expect(parseBudgetPeriod('DAILY', '2026-11-26')).toMatchObject({
      period: '2026-11-26',
      startsOn: '2026-11-26',
      from: '2026-11-26',
      to: '2026-11-26',
      totalDays: 1,
    });

    expect(parseBudgetPeriod('WEEKLY', '2026-W48')).toMatchObject({
      period: '2026-W48',
      startsOn: '2026-11-23',
      from: '2026-11-23',
      to: '2026-11-29',
      totalDays: 7,
    });

    expect(parseBudgetPeriod('MONTHLY', '2024-02')).toMatchObject({
      period: '2024-02',
      startsOn: '2024-02-01',
      from: '2024-02-01',
      to: '2024-02-29',
      totalDays: 29,
    });

    expect(parseBudgetPeriod('YEARLY', '2024')).toMatchObject({
      period: '2024',
      startsOn: '2024-01-01',
      from: '2024-01-01',
      to: '2024-12-31',
      totalDays: 366,
    });

    expect(parseBudgetPeriod('YEARLY', '2026')).toMatchObject({
      period: '2026',
      from: '2026-01-01',
      to: '2026-12-31',
      totalDays: 365,
    });
  });

  it('handles 53-week ISO years and year-boundary dates', () => {
    expect(isoWeekForDate('2025-12-29')).toEqual({
      period: '2026-W01',
      monday: '2025-12-29',
      sunday: '2026-01-04',
    });

    expect(parseBudgetPeriod('WEEKLY', '2026-W53')).toMatchObject({
      period: '2026-W53',
      startsOn: '2026-12-28',
      from: '2026-12-28',
      to: '2027-01-03',
      totalDays: 7,
    });

    expect(() => parseBudgetPeriod('WEEKLY', '2025-W53')).toThrow(BadRequestException);
    expect(() => parseBudgetPeriod('DAILY', '2025-02-29')).toThrow(BadRequestException);
    expect(() => parseBudgetPeriod('MONTHLY', '2025-13')).toThrow(BadRequestException);
    expect(() => parseBudgetPeriod('YEARLY', '0000')).toThrow(BadRequestException);
  });

  it('shifts periods cleanly across boundaries and round-trips start dates', () => {
    expect(shiftBudgetPeriod('DAILY', '2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftBudgetPeriod('WEEKLY', '2026-W53', 1)).toBe('2027-W01');
    expect(shiftBudgetPeriod('WEEKLY', '2026-W01', -1)).toBe('2025-W52');
    expect(shiftBudgetPeriod('MONTHLY', '2026-01', -1)).toBe('2025-12');
    expect(shiftBudgetPeriod('YEARLY', '2026', 1)).toBe('2027');

    expect(currentPeriodFor('WEEKLY', '2026-11-26')).toBe('2026-W48');
    expect(periodFromStartDate('WEEKLY', new Date('2026-11-23T00:00:00.000Z'))).toBe('2026-W48');
    expect(periodFromStartDate('MONTHLY', new Date('2026-11-01T00:00:00.000Z'))).toBe('2026-11');
  });

  it('computes elapsed pace for past, current, and future periods', () => {
    const nov = parseBudgetPeriod('MONTHLY', '2026-11');
    expect(computeBudgetPace(nov, '2026-10-31')).toEqual({
      elapsedDays: 0,
      totalDays: 30,
      elapsedPct: '0.0',
    });
    expect(computeBudgetPace(nov, '2026-12-01')).toEqual({
      elapsedDays: 30,
      totalDays: 30,
      elapsedPct: '100.0',
    });
    expect(computeBudgetPace(nov, '2026-11-15')).toEqual({
      elapsedDays: 15,
      totalDays: 30,
      elapsedPct: '50.0',
    });
  });
});
