import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { computeGoalMetrics } from './savings-goals.service.js';

describe('computeGoalMetrics', () => {
  it('computes progress, remaining, and required monthly saving accurately', () => {
    const metrics = computeGoalMetrics(new Decimal('1200.00'), new Decimal('300.00'), '2026-10-01', '2026-04-01');
    expect(metrics).toEqual({
      progressPct: '25.0',
      remainingAmount: '900.00',
      requiredMonthlySaving: '150.00',
      status: 'ON_TRACK',
    });
  });

  it('marks fully funded goals as COMPLETED and past-due goals as OVERDUE', () => {
    expect(computeGoalMetrics(new Decimal('500.00'), new Decimal('600.00'), '2026-10-01', '2026-04-01')).toEqual({
      progressPct: '100.0',
      remainingAmount: '0.00',
      requiredMonthlySaving: null,
      status: 'COMPLETED',
    });

    expect(computeGoalMetrics(new Decimal('500.00'), new Decimal('200.00'), '2026-03-01', '2026-04-01')).toEqual({
      progressPct: '40.0',
      remainingAmount: '300.00',
      requiredMonthlySaving: '300.00',
      status: 'OVERDUE',
    });
  });
});
