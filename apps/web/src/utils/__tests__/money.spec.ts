import { describe, expect, it } from 'vitest'
import { formatMoney, toApiAmount, toApiRate, toApiSignedAmount, todayIso } from '../money'

describe('toApiAmount', () => {
  it('accepts a decimal comma and a decimal point and returns a point', () => {
    expect(toApiAmount('12,50')).toBe('12.50')
    expect(toApiAmount('12.5')).toBe('12.5')
    expect(toApiAmount('1 434,5')).toBe('1434.5')
    expect(toApiAmount('7')).toBe('7')
  })

  it('rejects zero, negatives, three decimals, thousands separators and text', () => {
    for (const bad of ['', '0', '0,00', '-5', '1,234', '1,234.50', '1.434,5', 'abc', '1e3', '12,']) {
      expect([bad, toApiAmount(bad)]).toEqual([bad, null])
    }
  })
})

describe('toApiSignedAmount', () => {
  it('allows a leading minus (overdrawn account) and zero', () => {
    expect(toApiSignedAmount('-12,5')).toBe('-12.5')
    expect(toApiSignedAmount('0')).toBe('0')
  })

  it('rejects garbage', () => {
    expect(toApiSignedAmount('--1')).toBeNull()
    expect(toApiSignedAmount('1,234')).toBeNull()
  })
})

describe('toApiRate', () => {
  it('accepts up to 8 decimals and rejects zero', () => {
    expect(toApiRate('1,0870')).toBe('1.0870')
    expect(toApiRate('0,12345678')).toBe('0.12345678')
    expect(toApiRate('0')).toBeNull()
    expect(toApiRate('1,123456789')).toBeNull()
  })
})

describe('formatMoney', () => {
  it('formats in the UI language', () => {
    expect(formatMoney('1234.5', 'EUR', 'en').replace(/\s/g, ' ')).toBe('€1,234.50')
    expect(formatMoney('1234.5', 'EUR', 'sk').replace(/\s/g, ' ')).toBe('1 234,50 €')
  })
})

describe('todayIso', () => {
  it('uses the local calendar date with zero padding', () => {
    expect(todayIso(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })
})
