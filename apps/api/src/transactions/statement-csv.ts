import { Decimal } from 'decimal.js';
import { parseCalendarDate } from '../common/calendar-date.js';

export const STATEMENT_PRESETS = ['AUTO', 'SLSP_GEORGE', 'REVOLUT', 'GENERIC'] as const;
export type StatementPreset = (typeof STATEMENT_PRESETS)[number];
export type ResolvedPreset = Exclude<StatementPreset, 'AUTO'>;

export interface StatementColumnMapping {
  delimiter?: ',' | ';' | '\t';
  dateColumn: number;
  amountColumn?: number;
  debitColumn?: number;
  creditColumn?: number;
  feeColumn?: number;
  currencyColumn?: number;
  descriptionColumn?: number;
  counterpartyColumn?: number;
  ibanColumn?: number;
  balanceColumn?: number;
  stateColumn?: number;
}

export interface ParsedStatementRow {
  rowNumber: number;
  occurredOn: string;
  type: 'EXPENSE' | 'INCOME';
  amount: string;
  currency: string | null;
  counterparty: string | null;
  counterpartyIban: string | null;
  description: string;
  balanceAfter: string | null;
  status: 'NEW' | 'SKIPPED';
  skipReason: string | null;
}

export interface ParsedStatement {
  detectedPreset: ResolvedPreset;
  delimiter: ',' | ';' | '\t';
  headers: string[];
  mapping: StatementColumnMapping;
  rows: ParsedStatementRow[];
  closingBalance: { date: string; balance: string } | null;
  skippedCount: number;
}

export interface MatchCandidate {
  id: string;
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER';
  accountId: string;
  toAccountId: string | null;
  accountAmount: string;
  toAmount: string | null;
  occurredOn: string;
  description: string | null;
  receiptId: string | null;
  merchantName: string | null;
}

export interface StatementMatch {
  transactionId: string;
  receiptId: string | null;
  occurredOn: string;
  amount: string;
  description: string | null;
  merchantName: string | null;
  confidence: 'HIGH' | 'MEDIUM';
}

export const MAX_STATEMENT_CSV_BYTES = 5 * 1024 * 1024;
export const MAX_STATEMENT_ROWS = 2000;

const DAY_MS = 86_400_000;

export function decodeCsvBuffer(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1250').decode(buffer);
  }
}

export function normalizeHeader(value: string): string {
  return value
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const firstLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 5);
  const sample = firstLines[0] ?? '';
  const counts: Record<',' | ';' | '\t', number> = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (let i = 0; i < sample.length; i += 1) {
    const ch = sample[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === ',' || ch === ';' || ch === '\t')) counts[ch] += 1;
  }
  if (counts[';'] >= counts[','] && counts[';'] >= counts['\t'] && counts[';'] > 0) return ';';
  if (counts['\t'] > counts[','] && counts['\t'] > 0) return '\t';
  return ',';
}

export function parseCsvTable(text: string, delimiter: ',' | ';' | '\t'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

/** Parses European or US signed decimal strings strictly into Decimal (never float). */
export function parseSignedDecimal(raw: string | undefined): Decimal | null {
  if (!raw) return null;
  let cleaned = raw
    .trim()
    .replace(/[\u00A0\u202F\s]/g, '')
    .replace(/[€$£]/g, '')
    .replace(/(?:EUR|USD|CZK|PLN|HUF)$/i, '');
  if (!cleaned) return null;

  let negative = false;
  if (cleaned.startsWith('(') && cleaned.endsWith(')')) {
    negative = true;
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.startsWith('-')) {
    negative = !negative;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('+')) {
    cleaned = cleaned.slice(1);
  }

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      cleaned = cleaned.replaceAll('.', '').replace(',', '.');
    } else {
      cleaned = cleaned.replaceAll(',', '');
    }
  } else if (lastComma !== -1) {
    const parts = cleaned.split(',');
    if (parts.length === 2 && parts[1]!.length <= 2) {
      cleaned = `${parts[0]}.${parts[1]}`;
    } else if (parts.length > 2 || parts[1]!.length === 3) {
      cleaned = cleaned.replaceAll(',', '');
    } else {
      cleaned = cleaned.replace(',', '.');
    }
  } else if (lastDot !== -1) {
    const parts = cleaned.split('.');
    if (parts.length > 2) cleaned = cleaned.replaceAll('.', '');
  }

  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const value = new Decimal(cleaned);
  return negative && !value.isZero() ? value.neg() : value;
}

export function parseStatementDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(trimmed);
  if (iso) {
    const candidate = `${iso[1]}-${iso[2]}-${iso[3]}`;
    return parseCalendarDate(candidate) ? candidate : null;
  }

  const dmy = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s.*)?$/.exec(trimmed);
  if (dmy) {
    const candidate = `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}`;
    return parseCalendarDate(candidate) ? candidate : null;
  }

  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s.*)?$/.exec(trimmed);
  if (slash) {
    const first = Number(slash[1]);
    const second = Number(slash[2]);
    // Prefer DD/MM/YYYY (European), fall back to MM/DD/YYYY only if second > 12.
    const [day, month] = second > 12 ? [second, first] : [first, second];
    const candidate = `${slash[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return parseCalendarDate(candidate) ? candidate : null;
  }

  return null;
}

function findColumn(normalizedHeaders: string[], patterns: string[]): number | undefined {
  for (const pattern of patterns) {
    const exact = normalizedHeaders.findIndex((header) => header === pattern);
    if (exact !== -1) return exact;
  }
  for (const pattern of patterns) {
    const partial = normalizedHeaders.findIndex((header) => header.includes(pattern));
    if (partial !== -1) return partial;
  }
  return undefined;
}

function detectPresetFromHeaders(normalizedHeaders: string[]): ResolvedPreset {
  const joined = normalizedHeaders.join('|');
  if (
    normalizedHeaders.includes('started date') &&
    normalizedHeaders.includes('completed date') &&
    normalizedHeaders.includes('state')
  ) {
    return 'REVOLUT';
  }
  if (
    joined.includes('datum zauctovania') ||
    joined.includes('nazov protistrany') ||
    joined.includes('sprava pre prijemcu') ||
    (joined.includes('booking date') && joined.includes('partner name'))
  ) {
    return 'SLSP_GEORGE';
  }
  return 'GENERIC';
}

function buildMappingForPreset(
  preset: ResolvedPreset,
  normalizedHeaders: string[],
  delimiter: ',' | ';' | '\t',
): StatementColumnMapping {
  if (preset === 'REVOLUT') {
    return {
      delimiter,
      dateColumn: findColumn(normalizedHeaders, ['completed date', 'started date', 'date']) ?? 0,
      amountColumn: findColumn(normalizedHeaders, ['amount']),
      feeColumn: findColumn(normalizedHeaders, ['fee']),
      currencyColumn: findColumn(normalizedHeaders, ['currency']),
      descriptionColumn: findColumn(normalizedHeaders, ['description', 'type']),
      balanceColumn: findColumn(normalizedHeaders, ['balance']),
      stateColumn: findColumn(normalizedHeaders, ['state']),
    };
  }

  if (preset === 'SLSP_GEORGE') {
    return {
      delimiter,
      dateColumn:
        findColumn(normalizedHeaders, [
          'datum zauctovania',
          'booking date',
          'datum valuty',
          'value date',
          'datum',
          'date',
        ]) ?? 0,
      amountColumn: findColumn(normalizedHeaders, ['suma', 'ciastka', 'amount', 'obrat']),
      currencyColumn: findColumn(normalizedHeaders, ['mena', 'currency']),
      counterpartyColumn: findColumn(normalizedHeaders, [
        'nazov protistrany',
        'partner name',
        'protistrana',
        'nazov protiuctu',
        'prijemca',
      ]),
      ibanColumn: findColumn(normalizedHeaders, [
        'cislo uctu protistrany',
        'protiucet',
        'partner iban',
        'counterparty iban',
        'iban',
      ]),
      descriptionColumn: findColumn(normalizedHeaders, [
        'popis',
        'sprava pre prijemcu',
        'informacia pre prijemcu',
        'poznamka',
        'reference',
        'description',
        'note',
      ]),
      balanceColumn: findColumn(normalizedHeaders, ['zostatok', 'balance']),
    };
  }

  const amountColumn = findColumn(normalizedHeaders, ['amount', 'suma', 'ciastka', 'value', 'castka']);
  const debitColumn = amountColumn === undefined ? findColumn(normalizedHeaders, ['debit', 'withdrawal', 'debet', 'vydavok', 'outflow']) : undefined;
  const creditColumn = amountColumn === undefined ? findColumn(normalizedHeaders, ['credit', 'deposit', 'kredit', 'prijem', 'inflow']) : undefined;

  return {
    delimiter,
    dateColumn:
      findColumn(normalizedHeaders, [
        'date',
        'booking date',
        'completed date',
        'transaction date',
        'datum',
        'datum zauctovania',
      ]) ?? 0,
    amountColumn,
    debitColumn,
    creditColumn,
    currencyColumn: findColumn(normalizedHeaders, ['currency', 'mena']),
    counterpartyColumn: findColumn(normalizedHeaders, ['counterparty', 'merchant', 'payee', 'partner', 'protistrana']),
    ibanColumn: findColumn(normalizedHeaders, ['iban', 'counterparty iban', 'partner iban', 'protiucet']),
    descriptionColumn: findColumn(normalizedHeaders, ['description', 'memo', 'note', 'reference', 'popis', 'poznamka', 'text']),
    balanceColumn: findColumn(normalizedHeaders, ['balance', 'closing balance', 'running balance', 'zostatok']),
  };
}

export function parseStatementCsv(
  buffer: Buffer,
  options: { preset?: StatementPreset; mapping?: Partial<StatementColumnMapping> } = {},
): ParsedStatement {
  const text = decodeCsvBuffer(buffer);
  const requestedDelimiter = options.mapping?.delimiter;
  const delimiter = requestedDelimiter ?? detectDelimiter(text);
  const table = parseCsvTable(text, delimiter);
  if (table.length < 2) {
    throw new Error('STATEMENT_EMPTY');
  }

  const headers = table[0]!;
  const normalizedHeaders = headers.map(normalizeHeader);
  const detectedPreset: ResolvedPreset =
    options.preset && options.preset !== 'AUTO' ? options.preset : detectPresetFromHeaders(normalizedHeaders);
  const baseMapping = buildMappingForPreset(detectedPreset, normalizedHeaders, delimiter);
  const mapping: StatementColumnMapping = {
    ...baseMapping,
    ...options.mapping,
    delimiter,
  };

  if (mapping.amountColumn === undefined && mapping.debitColumn === undefined && mapping.creditColumn === undefined) {
    throw new Error('STATEMENT_AMOUNT_COLUMN_MISSING');
  }

  const dataRows = table.slice(1, MAX_STATEMENT_ROWS + 1);
  const rows: ParsedStatementRow[] = [];
  let skippedCount = 0;

  let latestDatedBalance: { date: string; rowIndex: number; balance: string } | null = null;
  // Detect whether CSV is newest-first (descending) or oldest-first (ascending) for ties on the same date.
  const firstValidDate = dataRows.map((r) => parseStatementDate(r[mapping.dateColumn])).find(Boolean);
  const lastValidDate = [...dataRows].reverse().map((r) => parseStatementDate(r[mapping.dateColumn])).find(Boolean);
  const descending = Boolean(firstValidDate && lastValidDate && firstValidDate > lastValidDate);

  for (let i = 0; i < dataRows.length; i += 1) {
    const cells = dataRows[i]!;
    const rowNumber = i + 2;
    const rawState = mapping.stateColumn !== undefined ? (cells[mapping.stateColumn] ?? '').trim().toUpperCase() : '';
    const occurredOn = parseStatementDate(cells[mapping.dateColumn]);
    const currencyRaw = mapping.currencyColumn !== undefined ? (cells[mapping.currencyColumn] ?? '').trim().toUpperCase() : '';
    const currency = /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : null;

    const counterparty = mapping.counterpartyColumn !== undefined ? (cells[mapping.counterpartyColumn] ?? '').trim() : '';
    const counterpartyIbanRaw = mapping.ibanColumn !== undefined ? (cells[mapping.ibanColumn] ?? '').trim() : '';
    const counterpartyIban = counterpartyIbanRaw ? counterpartyIbanRaw.replace(/[\s-]+/g, '').toUpperCase().slice(0, 60) : null;
    const desc = mapping.descriptionColumn !== undefined ? (cells[mapping.descriptionColumn] ?? '').trim() : '';
    const parts = [counterparty, desc].filter((part, idx, arr) => part.length > 0 && arr.indexOf(part) === idx);
    const description = parts.join(' — ').slice(0, 500);

    const balanceDecimal = mapping.balanceColumn !== undefined ? parseSignedDecimal(cells[mapping.balanceColumn]) : null;
    const balanceAfter = balanceDecimal ? balanceDecimal.toFixed(2) : null;

    let signedAmount: Decimal | null = null;
    if (mapping.amountColumn !== undefined) {
      signedAmount = parseSignedDecimal(cells[mapping.amountColumn]);
      if (signedAmount && mapping.feeColumn !== undefined) {
        const fee = parseSignedDecimal(cells[mapping.feeColumn]);
        if (fee && !fee.isZero()) {
          // Revolut Fee column is a positive fee deducted from the account in addition to Amount.
          signedAmount = signedAmount.minus(fee.abs());
        }
      }
    } else {
      const debit = mapping.debitColumn !== undefined ? parseSignedDecimal(cells[mapping.debitColumn]) : null;
      const credit = mapping.creditColumn !== undefined ? parseSignedDecimal(cells[mapping.creditColumn]) : null;
      if (debit && !debit.isZero()) signedAmount = debit.abs().neg();
      else if (credit && !credit.isZero()) signedAmount = credit.abs();
    }

    if (rawState && rawState !== 'COMPLETED' && rawState !== 'BOOKED' && rawState !== 'POSTED') {
      skippedCount += 1;
      rows.push({
        rowNumber,
        occurredOn: occurredOn ?? '',
        type: signedAmount && signedAmount.gt(0) ? 'INCOME' : 'EXPENSE',
        amount: signedAmount ? signedAmount.abs().toFixed(2) : '0.00',
        currency,
        counterparty: counterparty || null,
        counterpartyIban,
        description,
        balanceAfter,
        status: 'SKIPPED',
        skipReason: `STATE_${rawState}`,
      });
      continue;
    }

    if (!occurredOn || !signedAmount || signedAmount.isZero()) {
      skippedCount += 1;
      rows.push({
        rowNumber,
        occurredOn: occurredOn ?? '',
        type: signedAmount && signedAmount.gt(0) ? 'INCOME' : 'EXPENSE',
        amount: signedAmount ? signedAmount.abs().toFixed(2) : '0.00',
        currency,
        counterparty: counterparty || null,
        counterpartyIban,
        description,
        balanceAfter,
        status: 'SKIPPED',
        skipReason: !occurredOn ? 'INVALID_DATE' : 'ZERO_OR_INVALID_AMOUNT',
      });
      continue;
    }

    if (balanceAfter !== null) {
      if (
        !latestDatedBalance ||
        occurredOn > latestDatedBalance.date ||
        (occurredOn === latestDatedBalance.date && (descending ? i < latestDatedBalance.rowIndex : i > latestDatedBalance.rowIndex))
      ) {
        latestDatedBalance = { date: occurredOn, rowIndex: i, balance: balanceAfter };
      }
    }

    rows.push({
      rowNumber,
      occurredOn,
      type: signedAmount.gt(0) ? 'INCOME' : 'EXPENSE',
      amount: signedAmount.abs().toFixed(2),
      currency,
      counterparty: counterparty || null,
      counterpartyIban,
      description,
      balanceAfter,
      status: 'NEW',
      skipReason: null,
    });
  }

  return {
    detectedPreset,
    delimiter,
    headers,
    mapping,
    rows,
    closingBalance: latestDatedBalance ? { date: latestDatedBalance.date, balance: latestDatedBalance.balance } : null,
    skippedCount,
  };
}

function textTokens(value: string | null): Set<string> {
  if (!value) return new Set();
  return new Set(
    normalizeHeader(value)
      .split(' ')
      .filter((token) => token.length >= 3),
  );
}

function dateDistanceDays(a: string, b: string): number {
  const t1 = Date.parse(`${a}T00:00:00Z`);
  const t2 = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 9999;
  return Math.abs(Math.round((t1 - t2) / DAY_MS));
}

function candidateForAccount(
  tx: MatchCandidate,
  accountId: string,
): { direction: 'EXPENSE' | 'INCOME'; amount: string } | null {
  if (tx.type === 'EXPENSE' && tx.accountId === accountId) {
    return { direction: 'EXPENSE', amount: tx.accountAmount };
  }
  if (tx.type === 'INCOME' && tx.accountId === accountId) {
    return { direction: 'INCOME', amount: tx.accountAmount };
  }
  if (tx.type === 'TRANSFER') {
    if (tx.accountId === accountId) return { direction: 'EXPENSE', amount: tx.accountAmount };
    if (tx.toAccountId === accountId && tx.toAmount) return { direction: 'INCOME', amount: tx.toAmount };
  }
  return null;
}

/**
 * Matches parsed statement rows 1-to-1 against existing transactions/receipts on the same account.
 * Matches exact amount + direction within a ±3 calendar day window, preferring receipts, exact dates,
 * and description/merchant token overlap.
 */
export function matchStatementRows(
  rows: ParsedStatementRow[],
  candidates: MatchCandidate[],
  accountId: string,
  accountCurrency: string,
  toleranceDays = 3,
): Map<number, StatementMatch> {
  const normalizedCandidates = candidates
    .map((tx) => {
      const normalized = candidateForAccount(tx, accountId);
      if (!normalized) return null;
      return {
        tx,
        direction: normalized.direction,
        amount: new Decimal(normalized.amount).toFixed(2),
        tokens: new Set([...textTokens(tx.merchantName), ...textTokens(tx.description)]),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  interface ScoredPair {
    rowNumber: number;
    candidateId: string;
    score: number;
    distance: number;
    hasTextOverlap: boolean;
    match: StatementMatch;
  }

  const pairs: ScoredPair[] = [];
  for (const row of rows) {
    if (row.status !== 'NEW') continue;
    if (row.currency && row.currency !== accountCurrency) continue;
    const rowAmount = new Decimal(row.amount).toFixed(2);
    const rowTokens = textTokens(row.description);

    for (const candidate of normalizedCandidates) {
      if (candidate.direction !== row.type || candidate.amount !== rowAmount) continue;
      const distance = dateDistanceDays(row.occurredOn, candidate.tx.occurredOn);
      if (distance > toleranceDays) continue;

      let overlap = 0;
      for (const token of rowTokens) {
        if (candidate.tokens.has(token)) overlap += 1;
      }

      const score =
        (toleranceDays - distance) * 10 +
        (candidate.tx.receiptId ? 15 : 0) +
        Math.min(overlap, 5) * 6;

      pairs.push({
        rowNumber: row.rowNumber,
        candidateId: candidate.tx.id,
        score,
        distance,
        hasTextOverlap: overlap > 0,
        match: {
          transactionId: candidate.tx.id,
          receiptId: candidate.tx.receiptId,
          occurredOn: candidate.tx.occurredOn,
          amount: candidate.amount,
          description: candidate.tx.description,
          merchantName: candidate.tx.merchantName,
          confidence: distance === 0 || overlap > 0 || Boolean(candidate.tx.receiptId) ? 'HIGH' : 'MEDIUM',
        },
      });
    }
  }

  pairs.sort((a, b) => b.score - a.score || a.distance - b.distance || a.rowNumber - b.rowNumber);

  const matchedRows = new Map<number, StatementMatch>();
  const usedCandidates = new Set<string>();
  for (const pair of pairs) {
    if (matchedRows.has(pair.rowNumber) || usedCandidates.has(pair.candidateId)) continue;
    matchedRows.set(pair.rowNumber, pair.match);
    usedCandidates.add(pair.candidateId);
  }
  return matchedRows;
}
