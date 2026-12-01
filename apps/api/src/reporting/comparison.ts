import type { ComparedRow } from './reporting.dto.js';
import type { ComparisonAmount } from './report-query.js';

const cents = (amount: string) => BigInt(amount.replace('.', ''));

function euros(value: bigint): string {
  const digits = (value < 0n ? -value : value).toString().padStart(3, '0');
  return `${value < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function amounts(previous: bigint, current: bigint) {
  return { previousEur: euros(previous), currentEur: euros(current), changeEur: euros(current - previous) };
}

export function compareAmounts(previous: ComparisonAmount[], current: ComparisonAmount[]) {
  const left = new Map(previous.map((row) => [row.id, row]));
  const right = new Map(current.map((row) => [row.id, row]));
  const sums = [0n, 0n] as [bigint, bigint];
  const entries = [...new Set([...right.keys(), ...left.keys()])].map((id) => {
    const before = left.get(id);
    const after = right.get(id);
    const { nameEn, nameSk, kind, archived } = after ?? before!;
    const a = cents(before?.amountEur ?? '0.00');
    const b = cents(after?.amountEur ?? '0.00');
    sums[0] += a;
    sums[1] += b;
    const row: ComparedRow = { id, nameEn, nameSk, kind, archived, ...amounts(a, b) };
    const magnitude = (value: bigint) => value < 0n ? -value : value;
    return { row, weight: magnitude(a) + magnitude(b) };
  });
  entries.sort((a, b) => {
    if (a.weight !== b.weight) return a.weight > b.weight ? -1 : 1;
    return (a.row.nameEn ?? '').localeCompare(b.row.nameEn ?? '') || (a.row.id ?? '').localeCompare(b.row.id ?? '');
  });
  return { totals: amounts(...sums), rows: entries.map(({ row }) => row) };
}
