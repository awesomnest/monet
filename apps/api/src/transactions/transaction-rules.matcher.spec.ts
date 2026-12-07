import { describe, expect, it } from 'vitest';
import {
  findMatchingTransactionRule,
  normalizeIban,
  normalizeMatchText,
  validateRuleRegex,
  type EvaluableTransactionRule,
} from './transaction-rules.matcher.js';

const baseRule = (overrides: Partial<EvaluableTransactionRule> = {}): EvaluableTransactionRule => ({
  id: '0192a000-0000-7000-8000-000000000001',
  name: 'Groceries',
  priority: 100,
  isActive: true,
  accountId: null,
  transactionType: null,
  field: 'DESCRIPTION',
  matchMode: 'CONTAINS',
  pattern: 'lidl',
  categoryId: 'cat-1',
  incomeSourceId: null,
  beneficiaryId: null,
  eventId: null,
  cleanDescription: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('transaction-rules.matcher', () => {
  it('normalizes diacritics and whitespace for text matching', () => {
    expect(normalizeMatchText('  Slovenská   Sporiteľňa  ')).toBe('slovenska sporitelna');
    expect(normalizeIban('sk89 7500 0000 0000 1234 5671')).toBe('SK8975000000000012345671');
  });

  it('rejects unsafe or invalid regex patterns', () => {
    expect(validateRuleRegex('(a+)+$').ok).toBe(false);
    expect(validateRuleRegex('(foo|foobar)+').ok).toBe(false);
    expect(validateRuleRegex('(a)\\1').ok).toBe(false);
    expect(validateRuleRegex('[unclosed').ok).toBe(false);
    expect(validateRuleRegex('^POS\\s+LIDL').ok).toBe(true);
  });

  it('matches by priority order and respects account and type scoping', () => {
    const generic = baseRule({ id: 'r1', name: 'Generic', priority: 200, pattern: 'tesco', categoryId: 'cat-generic' });
    const specific = baseRule({
      id: 'r2',
      name: 'Account specific',
      priority: 50,
      accountId: 'acc-1',
      transactionType: 'EXPENSE',
      field: 'COUNTERPARTY',
      pattern: 'Tesco Stores',
      categoryId: 'cat-specific',
      cleanDescription: 'Tesco',
    });

    const match1 = findMatchingTransactionRule(
      { accountId: 'acc-1', type: 'EXPENSE', counterparty: 'TESCO STORES SR', description: 'Card Tesco' },
      [generic, specific],
    );
    expect(match1).toMatchObject({ ruleId: 'r2', categoryId: 'cat-specific', cleanDescription: 'Tesco' });

    const match2 = findMatchingTransactionRule(
      { accountId: 'acc-2', type: 'EXPENSE', counterparty: 'TESCO STORES SR', description: 'Card Tesco' },
      [generic, specific],
    );
    expect(match2).toMatchObject({ ruleId: 'r1', categoryId: 'cat-generic' });
  });

  it('matches IBAN rules from explicit iban column or embedded description', () => {
    const ibanRule = baseRule({
      id: 'r-iban',
      name: 'Landlord rent',
      field: 'IBAN',
      matchMode: 'EXACT',
      pattern: 'SK89 7500 0000 0000 1234 5671',
      categoryId: 'cat-rent',
    });

    expect(
      findMatchingTransactionRule(
        { type: 'EXPENSE', iban: 'sk8975000000000012345671', description: 'Rent' },
        [ibanRule],
      )?.categoryId,
    ).toBe('cat-rent');

    expect(
      findMatchingTransactionRule(
        { type: 'EXPENSE', description: 'Transfer to SK89 7500 0000 0000 1234 5671 April' },
        [ibanRule],
      )?.categoryId,
    ).toBe('cat-rent');
  });

  it('supports REGEX and skips inactive rules', () => {
    const inactive = baseRule({ id: 'r-off', isActive: false, priority: 1, pattern: 'spotify' });
    const regexRule = baseRule({
      id: 'r-re',
      name: 'Streaming',
      matchMode: 'REGEX',
      pattern: '^spotify\\s+p\\d+$',
      categoryId: 'cat-sub',
    });

    expect(
      findMatchingTransactionRule({ type: 'EXPENSE', description: 'SPOTIFY P12345' }, [inactive, regexRule]),
    ).toMatchObject({ ruleId: 'r-re', categoryId: 'cat-sub' });
  });
});
