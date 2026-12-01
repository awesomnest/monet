import type { BudgetCadence } from '@/api/budgets'
import { fromMoneyCents, moneyCents } from '@/utils/money'

const DAY_MS = 86_400_000
const DATE_PATTERN = /^(?!0000)\d{4}-\d{2}-\d{2}$/
const WEEK_PATTERN = /^(?!0000)(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/
const MONTH_PATTERN = /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/
const YEAR_PATTERN = /^(?!0000)\d{4}$/

function toIsoDate(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10)
}

function utcMs(iso: string): number {
  return Date.parse(`${iso}T00:00:00.000Z`)
}

function isoDow(ms: number): number {
  const d = new Date(ms).getUTCDay()
  return d === 0 ? 7 : d
}

function isoWeek1MondayMs(isoYear: number): number {
  const jan4 = Date.UTC(isoYear, 0, 4)
  return jan4 - (isoDow(jan4) - 1) * DAY_MS
}

export function bratislavaTodayIso(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short',
    timeZone: 'Europe/Bratislava',
  }).format(now)
}

export function isoWeekFromDate(isoDate: string): { period: string; from: string; to: string } {
  const ms = utcMs(isoDate)
  const dow = isoDow(ms)
  const mondayMs = ms - (dow - 1) * DAY_MS
  const thursdayMs = mondayMs + 3 * DAY_MS
  const isoYear = new Date(thursdayMs).getUTCFullYear()
  const weekNum = Math.round((mondayMs - isoWeek1MondayMs(isoYear)) / (7 * DAY_MS)) + 1
  return {
    period: `${String(isoYear).padStart(4, '0')}-W${String(weekNum).padStart(2, '0')}`,
    from: toIsoDate(mondayMs),
    to: toIsoDate(mondayMs + 6 * DAY_MS),
  }
}

export function currentBudgetPeriod(cadence: BudgetCadence, today = bratislavaTodayIso()): string {
  switch (cadence) {
    case 'DAILY':
      return today
    case 'WEEKLY':
      return isoWeekFromDate(today).period
    case 'MONTHLY':
      return today.slice(0, 7)
    case 'YEARLY':
      return today.slice(0, 4)
  }
}

export function isValidBudgetPeriod(cadence: BudgetCadence, period: string): boolean {
  if (cadence === 'DAILY') {
    if (!DATE_PATTERN.test(period)) return false
    const d = new Date(`${period}T00:00:00.000Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === period
  }
  if (cadence === 'WEEKLY') {
    const match = WEEK_PATTERN.exec(period)
    if (!match) return false
    const isoYear = Number(match[1])
    const weekNum = Number(match[2])
    const mondayMs = isoWeek1MondayMs(isoYear) + (weekNum - 1) * 7 * DAY_MS
    return new Date(mondayMs + 3 * DAY_MS).getUTCFullYear() === isoYear
  }
  if (cadence === 'MONTHLY') return MONTH_PATTERN.test(period)
  return YEAR_PATTERN.test(period)
}

export function periodBounds(cadence: BudgetCadence, period: string): { from: string; to: string } {
  if (cadence === 'DAILY') return { from: period, to: period }
  if (cadence === 'WEEKLY') {
    const match = WEEK_PATTERN.exec(period)
    if (!match) return { from: '', to: '' }
    const mondayMs = isoWeek1MondayMs(Number(match[1])) + (Number(match[2]) - 1) * 7 * DAY_MS
    return { from: toIsoDate(mondayMs), to: toIsoDate(mondayMs + 6 * DAY_MS) }
  }
  if (cadence === 'MONTHLY') {
    const from = `${period}-01`
    const end = new Date(`${from}T00:00:00.000Z`)
    end.setUTCMonth(end.getUTCMonth() + 1, 0)
    return { from, to: end.toISOString().slice(0, 10) }
  }
  return { from: `${period}-01-01`, to: `${period}-12-31` }
}

export function shiftBudgetPeriod(cadence: BudgetCadence, period: string, delta: number): string {
  if (delta === 0) return period
  if (cadence === 'DAILY') {
    return toIsoDate(utcMs(period) + delta * DAY_MS)
  }
  if (cadence === 'WEEKLY') {
    const { from } = periodBounds('WEEKLY', period)
    return isoWeekFromDate(toIsoDate(utcMs(from) + delta * 7 * DAY_MS)).period
  }
  if (cadence === 'MONTHLY') {
    const d = new Date(`${period}-01T00:00:00.000Z`)
    d.setUTCMonth(d.getUTCMonth() + delta)
    return d.toISOString().slice(0, 7)
  }
  return String(Math.max(1, Number(period) + delta)).padStart(4, '0')
}

export function formatBudgetPeriodLabel(
  cadence: BudgetCadence,
  period: string,
  locale: string,
): string {
  const lang = locale === 'sk' ? 'sk-SK' : 'en-GB'
  if (cadence === 'DAILY') {
    return new Intl.DateTimeFormat(lang, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${period}T00:00:00.000Z`))
  }
  if (cadence === 'WEEKLY') {
    const { from, to } = periodBounds('WEEKLY', period)
    if (!from || !to) return period
    const weekCode = period.slice(5)
    const fmt = new Intl.DateTimeFormat(lang, {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    })
    const startYear = from.slice(0, 4)
    const endYear = to.slice(0, 4)
    const yearSuffix = startYear === endYear ? ` ${startYear}` : ` ${startYear}/${endYear}`
    return `${weekCode} · ${fmt.format(new Date(`${from}T00:00:00.000Z`))} – ${fmt.format(new Date(`${to}T00:00:00.000Z`))}${yearSuffix}`
  }
  if (cadence === 'MONTHLY') {
    return new Intl.DateTimeFormat(lang, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${period}-01T00:00:00.000Z`))
  }
  return period
}

function roundDivHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator
}

/**
 * Converts an exact EUR decimal amount from one cadence to equivalent amounts
 * in all four cadences using exact BigInt cent arithmetic (never floating point).
 */
export function budgetCadenceEquivalents(
  cadence: BudgetCadence,
  amountEur: string,
): Record<BudgetCadence, string> | null {
  const cents = moneyCents(amountEur)
  if (cents === null || cents <= 0n) return null

  let dailyNum: bigint
  let dailyDen: bigint
  switch (cadence) {
    case 'DAILY':
      dailyNum = cents
      dailyDen = 1n
      break
    case 'WEEKLY':
      dailyNum = cents
      dailyDen = 7n
      break
    case 'MONTHLY':
      dailyNum = cents * 12n
      dailyDen = 365n
      break
    case 'YEARLY':
      dailyNum = cents
      dailyDen = 365n
      break
  }

  return {
    DAILY: cadence === 'DAILY' ? fromMoneyCents(cents) : fromMoneyCents(roundDivHalfUp(dailyNum, dailyDen)),
    WEEKLY: cadence === 'WEEKLY' ? fromMoneyCents(cents) : fromMoneyCents(roundDivHalfUp(dailyNum * 7n, dailyDen)),
    MONTHLY:
      cadence === 'MONTHLY'
        ? fromMoneyCents(cents)
        : fromMoneyCents(roundDivHalfUp(dailyNum * 365n, dailyDen * 12n)),
    YEARLY: cadence === 'YEARLY' ? fromMoneyCents(cents) : fromMoneyCents(roundDivHalfUp(dailyNum * 365n, dailyDen)),
  }
}

/** Rounds a spent amount up to a clean 5 EUR (or 1 EUR for small limits) suggestion. */
export function suggestBudgetLimit(spentEur: string): string {
  const cents = moneyCents(spentEur)
  if (cents === null || cents <= 0n) return ''
  const step = cents < 1000n ? 100n : 500n
  const rounded = ((cents + step - 1n) / step) * step
  return fromMoneyCents(rounded)
}
