export const reportCents = (value: string) => BigInt(value.replace('.', ''))
export const magnitude = (value: bigint) => value < 0n ? -value : value

export function ratio(value: bigint, scale: bigint): number {
  return scale === 0n ? 0 : Number(value * 1_000_000n / scale) / 1_000_000
}

export const currentMonth = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Bratislava', year: 'numeric', month: '2-digit',
}).format(new Date())

export function shiftMonth(month: string, count: number): string {
  const date = new Date(`${month}-01T00:00:00Z`)
  date.setUTCMonth(date.getUTCMonth() + count)
  return date.toISOString().slice(0, 7)
}

export function bounds(month: string) {
  const end = new Date(`${month}-01T00:00:00Z`)
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  return { from: `${month}-01`, to: end.toISOString().slice(0, 10) }
}
