/**
 * Money helpers for the UI. Amounts are decimal strings everywhere, never floating point
 * (plan section 26). The API always uses a decimal point; users may type a comma (section 27).
 */

const AMOUNT = /^\d{1,12}([.,]\d{1,2})?$/
const SIGNED_AMOUNT = /^-?\d{1,12}([.,]\d{1,2})?$/
const RATE = /^\d{1,10}([.,]\d{1,8})?$/

/** "1 434,5" or "1,434.50"-style input is not guessed at: spaces are removed, one separator is allowed. */
function clean(input: string): string {
  return input.replace(/\s+/g, '').trim()
}

/** Returns the API form ("12.50") of a positive amount typed by the user, or null if invalid. */
export function toApiAmount(input: string): string | null {
  const value = clean(input)
  if (!AMOUNT.test(value)) return null
  const normalized = value.replace(',', '.')
  return Number(normalized) > 0 ? normalized : null
}

/** Same as toApiAmount, but a leading minus is allowed (opening balance of an overdrawn account). */
export function toApiSignedAmount(input: string): string | null {
  const value = clean(input)
  return SIGNED_AMOUNT.test(value) ? value.replace(',', '.') : null
}

export function toApiRate(input: string): string | null {
  const value = clean(input)
  if (!RATE.test(value)) return null
  const normalized = value.replace(',', '.')
  return Number(normalized) > 0 ? normalized : null
}

/** Formats a decimal string for display in the UI language. Intl handles the exact string. */
export function formatMoney(amount: string, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale === 'sk' ? 'sk-SK' : 'en-GB', { style: 'currency', currency }).format(
    amount as unknown as number,
  )
}

/** Today in the browser's local calendar, as YYYY-MM-DD (the API takes plain dates). */
export function todayIso(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/** For adding and comparing receipt line amounts locally. */
export function moneyCents(input: string): bigint | null {
  const value = toApiSignedAmount(input)
  if (value === null) return null
  const [whole = '0', fraction = ''] = value.replace(/^-/, '').split('.')
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  return value.startsWith('-') ? -cents : cents
}

export function fromMoneyCents(cents: bigint): string {
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, '0')
  return `${cents < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`
}
