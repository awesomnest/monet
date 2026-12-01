import { describe, expect, it } from 'vitest'
import {
  budgetCadenceEquivalents,
  currentBudgetPeriod,
  formatBudgetPeriodLabel,
  isValidBudgetPeriod,
  periodBounds,
  shiftBudgetPeriod,
  suggestBudgetLimit,
} from '@/utils/budgetPeriods'

describe('budgetPeriods', () => {
  it('computes current periods and ISO week bounds accurately', () => {
    expect(currentBudgetPeriod('DAILY', '2026-11-26')).toBe('2026-11-26')
    expect(currentBudgetPeriod('WEEKLY', '2026-11-26')).toBe('2026-W48')
    expect(currentBudgetPeriod('MONTHLY', '2026-11-26')).toBe('2026-11')
    expect(currentBudgetPeriod('YEARLY', '2026-11-26')).toBe('2026')

    expect(periodBounds('WEEKLY', '2026-W48')).toEqual({ from: '2026-11-23', to: '2026-11-29' })
    expect(periodBounds('WEEKLY', '2026-W53')).toEqual({ from: '2026-12-28', to: '2027-01-03' })
    expect(periodBounds('MONTHLY', '2024-02')).toEqual({ from: '2024-02-01', to: '2024-02-29' })
    expect(periodBounds('YEARLY', '2026')).toEqual({ from: '2026-01-01', to: '2026-12-31' })
  })

  it('validates and shifts periods across 53-week and year boundaries', () => {
    expect(isValidBudgetPeriod('WEEKLY', '2026-W53')).toBe(true)
    expect(isValidBudgetPeriod('WEEKLY', '2025-W53')).toBe(false)
    expect(isValidBudgetPeriod('DAILY', '2025-02-29')).toBe(false)
    expect(isValidBudgetPeriod('MONTHLY', '2026-12')).toBe(true)
    expect(isValidBudgetPeriod('YEARLY', '2026')).toBe(true)

    expect(shiftBudgetPeriod('DAILY', '2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftBudgetPeriod('WEEKLY', '2026-W53', 1)).toBe('2027-W01')
    expect(shiftBudgetPeriod('WEEKLY', '2026-W01', -1)).toBe('2025-W52')
    expect(shiftBudgetPeriod('MONTHLY', '2026-01', -1)).toBe('2025-12')
    expect(shiftBudgetPeriod('YEARLY', '2026', -1)).toBe('2025')
  })

  it('computes exact BigInt cross-cadence equivalents and rounded suggestions', () => {
    expect(budgetCadenceEquivalents('MONTHLY', '100.00')).toEqual({
      DAILY: '3.29',
      WEEKLY: '23.01',
      MONTHLY: '100.00',
      YEARLY: '1200.00',
    })
    expect(budgetCadenceEquivalents('DAILY', '10.00')).toEqual({
      DAILY: '10.00',
      WEEKLY: '70.00',
      MONTHLY: '304.17',
      YEARLY: '3650.00',
    })
    expect(budgetCadenceEquivalents('WEEKLY', '0.00')).toBeNull()

    expect(suggestBudgetLimit('4.20')).toBe('5.00')
    expect(suggestBudgetLimit('68.50')).toBe('70.00')
    expect(suggestBudgetLimit('0.00')).toBe('')
  })

  it('formats readable labels in EN and SK', () => {
    expect(formatBudgetPeriodLabel('MONTHLY', '2026-11', 'en')).toContain('2026')
    expect(formatBudgetPeriodLabel('WEEKLY', '2026-W48', 'sk')).toContain('W48')
    expect(formatBudgetPeriodLabel('YEARLY', '2026', 'en')).toBe('2026')
  })
})
