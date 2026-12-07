import type { TransactionRuleField, TransactionRuleMatchMode, TransactionType } from '../generated/prisma/enums.js';

export const MAX_RULE_PATTERN_LENGTH = 200;

export interface EvaluableTransactionRule {
  id: string;
  name: string;
  priority: number;
  isActive: boolean;
  accountId: string | null;
  transactionType: TransactionType | null;
  field: TransactionRuleField;
  matchMode: TransactionRuleMatchMode;
  pattern: string;
  categoryId: string | null;
  incomeSourceId: string | null;
  beneficiaryId: string | null;
  eventId: string | null;
  cleanDescription: string | null;
  createdAt?: Date | string;
}

export interface RuleMatchCandidate {
  accountId?: string | null;
  type?: 'EXPENSE' | 'INCOME' | 'TRANSFER' | null;
  counterparty?: string | null;
  description?: string | null;
  iban?: string | null;
}

export interface TransactionRuleSuggestion {
  ruleId: string;
  ruleName: string;
  categoryId: string | null;
  incomeSourceId: string | null;
  beneficiaryId: string | null;
  eventId: string | null;
  cleanDescription: string | null;
}

const IBAN_REGEX = /\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){10,30}\b/;

// Reject nested quantifiers, backreferences, and overly complex alternations that can trigger ReDoS.
const UNSAFE_REGEX_PATTERNS = [
  /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/,
  /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)[+*{]/,
  /\\[1-9]/,
  /\{\d{3,}/,
];

export function validateRuleRegex(pattern: string): { ok: true; regex: RegExp } | { ok: false; reason: string } {
  const trimmed = pattern.trim();
  if (!trimmed) return { ok: false, reason: 'PATTERN_EMPTY' };
  if (trimmed.length > MAX_RULE_PATTERN_LENGTH) return { ok: false, reason: 'PATTERN_TOO_LONG' };
  for (const unsafe of UNSAFE_REGEX_PATTERNS) {
    if (unsafe.test(trimmed)) return { ok: false, reason: 'UNSAFE_REGEX' };
  }
  try {
    return { ok: true, regex: new RegExp(trimmed, 'i') };
  } catch {
    return { ok: false, reason: 'INVALID_REGEX' };
  }
}

export function normalizeMatchText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

export function normalizeIban(value: string): string {
  return value.replace(/[\s-]+/g, '').toUpperCase();
}

export function extractFieldValue(candidate: RuleMatchCandidate, field: TransactionRuleField): string | null {
  if (field === 'COUNTERPARTY') {
    const raw = candidate.counterparty?.trim();
    return raw ? raw : null;
  }
  if (field === 'IBAN') {
    const explicit = candidate.iban?.trim();
    if (explicit) return normalizeIban(explicit);
    const fallbackText = [candidate.counterparty, candidate.description].filter(Boolean).join(' ');
    const found = IBAN_REGEX.exec(fallbackText);
    return found ? normalizeIban(found[0]) : null;
  }
  const desc = candidate.description?.trim();
  return desc ? desc : null;
}

export function matchesRule(candidate: RuleMatchCandidate, rule: EvaluableTransactionRule): boolean {
  if (!rule.isActive) return false;
  if (rule.accountId && candidate.accountId && rule.accountId !== candidate.accountId) return false;
  if (rule.accountId && !candidate.accountId) return false;
  if (rule.transactionType && candidate.type && rule.transactionType !== candidate.type) return false;

  const rawValue = extractFieldValue(candidate, rule.field);
  if (!rawValue) return false;

  if (rule.matchMode === 'REGEX') {
    const compiled = validateRuleRegex(rule.pattern);
    if (!compiled.ok) return false;
    return compiled.regex.test(rawValue);
  }

  if (rule.field === 'IBAN') {
    const value = normalizeIban(rawValue);
    const needle = normalizeIban(rule.pattern);
    if (!needle) return false;
    return rule.matchMode === 'EXACT' ? value === needle : value.includes(needle);
  }

  const value = normalizeMatchText(rawValue);
  const needle = normalizeMatchText(rule.pattern);
  if (!needle) return false;
  return rule.matchMode === 'EXACT' ? value === needle : value.includes(needle);
}

export function sortTransactionRules<T extends EvaluableTransactionRule>(rules: readonly T[]): T[] {
  return [...rules].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (aTime !== bTime) return aTime - bTime;
    return a.id.localeCompare(b.id);
  });
}

export function findMatchingTransactionRule(
  candidate: RuleMatchCandidate,
  rules: readonly EvaluableTransactionRule[],
): TransactionRuleSuggestion | null {
  for (const rule of sortTransactionRules(rules)) {
    if (!matchesRule(candidate, rule)) continue;
    return {
      ruleId: rule.id,
      ruleName: rule.name,
      categoryId: rule.categoryId,
      incomeSourceId: rule.incomeSourceId,
      beneficiaryId: rule.beneficiaryId,
      eventId: rule.eventId,
      cleanDescription: rule.cleanDescription,
    };
  }
  return null;
}
