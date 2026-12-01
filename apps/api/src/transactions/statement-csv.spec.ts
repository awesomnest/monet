import { describe, expect, it } from 'vitest';
import {
  matchStatementRows,
  parseSignedDecimal,
  parseStatementCsv,
  parseStatementDate,
  type MatchCandidate,
} from './statement-csv.js';

describe('statement-csv', () => {
  it('parses European and US signed decimals strictly without float rounding', () => {
    expect(parseSignedDecimal('-1 234,56')?.toFixed(2)).toBe('-1234.56');
    expect(parseSignedDecimal('+42,50 EUR')?.toFixed(2)).toBe('42.50');
    expect(parseSignedDecimal('(19.99)')?.toFixed(2)).toBe('-19.99');
    expect(parseSignedDecimal('1,234.56')?.toFixed(2)).toBe('1234.56');
    expect(parseSignedDecimal('1.234,56')?.toFixed(2)).toBe('1234.56');
    expect(parseSignedDecimal('0.10')?.plus(parseSignedDecimal('0.20')!).toFixed(2)).toBe('0.30');
    expect(parseSignedDecimal('not-a-number')).toBeNull();
  });

  it('parses ISO, dot-DMY, and slash dates', () => {
    expect(parseStatementDate('2026-04-05 14:22:10')).toBe('2026-04-05');
    expect(parseStatementDate('05.04.2026')).toBe('2026-04-05');
    expect(parseStatementDate('5.4.2026 09:00')).toBe('2026-04-05');
    expect(parseStatementDate('05/04/2026')).toBe('2026-04-05');
    expect(parseStatementDate('31.02.2026')).toBeNull();
  });

  it('auto-detects and parses SLSP George semicolon CSV with UTF-8 BOM and running balance', () => {
    const csv = '\uFEFF' + [
      'Dátum zaúčtovania;Suma;Mena;Názov protistrany;Popis;Zostatok',
      '15.03.2026;-42,50;EUR;LIDL SLOVENSKO;Platba kartou;1 257,50',
      '16.03.2026;1 500,00;EUR;ACME s.r.o.;Mzda marec;2 757,50',
    ].join('\r\n');

    const parsed = parseStatementCsv(Buffer.from(csv, 'utf8'));
    expect(parsed.detectedPreset).toBe('SLSP_GEORGE');
    expect(parsed.delimiter).toBe(';');
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      occurredOn: '2026-03-15',
      type: 'EXPENSE',
      amount: '42.50',
      currency: 'EUR',
      description: 'LIDL SLOVENSKO — Platba kartou',
      balanceAfter: '1257.50',
      status: 'NEW',
    });
    expect(parsed.rows[1]).toMatchObject({
      occurredOn: '2026-03-16',
      type: 'INCOME',
      amount: '1500.00',
      balanceAfter: '2757.50',
      status: 'NEW',
    });
    expect(parsed.closingBalance).toEqual({ date: '2026-03-16', balance: '2757.50' });
  });

  it('auto-detects Revolut CSV, deducts non-zero fee, and skips non-completed states', () => {
    const csv = [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'CARD_PAYMENT,Current,2026-04-01 10:00:00,2026-04-01 12:00:00,"Coffee, Roasters",-4.50,0.00,EUR,COMPLETED,95.50',
      'CARD_PAYMENT,Current,2026-04-02 10:00:00,,Pending Hold,-10.00,0.00,EUR,PENDING,85.50',
      'EXCHANGE,Current,2026-04-03 08:00:00,2026-04-03 08:00:00,FX Fee Test,-20.00,0.50,EUR,COMPLETED,75.00',
      'CARD_PAYMENT,Current,2026-04-04 08:00:00,2026-04-04 08:00:00,Reverted,-5.00,0.00,EUR,REVERTED,75.00',
    ].join('\n');

    const parsed = parseStatementCsv(Buffer.from(csv, 'utf8'));
    expect(parsed.detectedPreset).toBe('REVOLUT');
    expect(parsed.rows).toHaveLength(4);
    expect(parsed.rows[0]).toMatchObject({
      occurredOn: '2026-04-01',
      type: 'EXPENSE',
      amount: '4.50',
      description: 'Coffee, Roasters',
      status: 'NEW',
    });
    expect(parsed.rows[1]).toMatchObject({ status: 'SKIPPED', skipReason: 'STATE_PENDING' });
    expect(parsed.rows[2]).toMatchObject({ occurredOn: '2026-04-03', amount: '20.50', status: 'NEW' });
    expect(parsed.rows[3]).toMatchObject({ status: 'SKIPPED', skipReason: 'STATE_REVERTED' });
    expect(parsed.closingBalance).toEqual({ date: '2026-04-03', balance: '75.00' });
  });

  it('supports generic CSV with separate debit/credit columns and custom mapping', () => {
    const csv = [
      'Booked\tMemo\tOutflow\tInflow',
      '2026-04-10\tRent\t750.00\t',
      '2026-04-11\tRefund\t\t25.00',
    ].join('\n');

    const parsed = parseStatementCsv(Buffer.from(csv, 'utf8'), {
      preset: 'GENERIC',
      mapping: { dateColumn: 0, descriptionColumn: 1, debitColumn: 2, creditColumn: 3 },
    });
    expect(parsed.detectedPreset).toBe('GENERIC');
    expect(parsed.delimiter).toBe('\t');
    expect(parsed.rows[0]).toMatchObject({ type: 'EXPENSE', amount: '750.00', description: 'Rent' });
    expect(parsed.rows[1]).toMatchObject({ type: 'INCOME', amount: '25.00', description: 'Refund' });
  });

  it('matches statement rows 1-to-1 against receipts and transactions within ±3 days', () => {
    const accountId = 'acc-1';
    const csv = [
      'Date,Description,Amount',
      '2026-04-02,LIDL BRATISLAVA,-12.50',
      '2026-04-02,CAFE ESPRESSO,-3.50',
      '2026-04-02,CAFE ESPRESSO SECOND,-3.50',
      '2026-04-08,TOO FAR,-12.50',
    ].join('\n');
    const parsed = parseStatementCsv(Buffer.from(csv, 'utf8'));

    const candidates: MatchCandidate[] = [
      {
        id: 'tx-receipt',
        type: 'EXPENSE',
        accountId,
        toAccountId: null,
        accountAmount: '12.50',
        toAmount: null,
        occurredOn: '2026-04-01',
        description: null,
        receiptId: 'rcpt-1',
        merchantName: 'Lidl Slovenská republika',
      },
      {
        id: 'tx-coffee',
        type: 'EXPENSE',
        accountId,
        toAccountId: null,
        accountAmount: '3.50',
        toAmount: null,
        occurredOn: '2026-04-02',
        description: 'Cafe Espresso',
        receiptId: null,
        merchantName: null,
      },
    ];

    const matches = matchStatementRows(parsed.rows, candidates, accountId, 'EUR');
    // Row 2 (LIDL) matches the receipt from 1 day earlier
    expect(matches.get(2)).toMatchObject({ transactionId: 'tx-receipt', receiptId: 'rcpt-1', confidence: 'HIGH' });
    // Only ONE of the two €3.50 rows matches tx-coffee (greedy 1-to-1)
    expect(matches.get(3)?.transactionId).toBe('tx-coffee');
    expect(matches.has(4)).toBe(false);
    // Row 5 (2026-04-08) is >3 days from 2026-04-01
    expect(matches.has(5)).toBe(false);
  });
});
