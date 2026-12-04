import { describe, expect, it } from 'vitest';
import {
  PLANNED_CATEGORY_TAXONOMY,
  lookupPlannedCategory,
  parseCategorySuggestion,
} from './category-names.js';

describe('category-names', () => {
  it('keeps planned taxonomy bilingual, unique, and within 3 hierarchy levels', () => {
    const sk = new Set<string>();
    const en = new Set<string>();
    for (const entry of PLANNED_CATEGORY_TAXONOMY) {
      const keySk = entry.nameSk.toLowerCase();
      const keyEn = entry.nameEn.toLowerCase();
      expect(sk.has(keySk)).toBe(false);
      expect(en.has(keyEn)).toBe(false);
      sk.add(keySk);
      en.add(keyEn);
      expect((entry.defaultParents?.length ?? 0) + 1).toBeLessThanOrEqual(3);
    }
    expect(lookupPlannedCategory('Cheese')).toEqual({
      nameSk: 'Syry',
      nameEn: 'Cheese',
      defaultParents: ['Potraviny', 'Mliečne výrobky'],
    });
  });

  it('parses > hierarchy paths and bilingual Sk / En labels into clean leaf and parents', () => {
    expect(parseCategorySuggestion({
      name: 'Potraviny > Mliečne výrobky > Syry / Cheese',
    })).toEqual({
      nameSk: 'Syry',
      nameEn: 'Cheese',
      displayName: 'Syry',
      leafCandidates: ['Syry / Cheese', 'Syry', 'Cheese'],
      parentSegments: [
        {
          sk: 'Potraviny',
          en: 'Groceries',
          display: 'Potraviny',
          candidates: ['Potraviny', 'Groceries'],
          defaultParents: [],
        },
        {
          sk: 'Mliečne výrobky',
          en: 'Dairy',
          display: 'Mliečne výrobky',
          candidates: ['Mliečne výrobky', 'Dairy'],
          defaultParents: ['Potraviny'],
        },
      ],
    });
  });

  it('inherits planned parent hierarchy when an AI suggestion supplies only a known leaf category', () => {
    const parsed = parseCategorySuggestion({ name: 'Kečup a horčica', nameSk: 'Omáčky a dochucovadlá', nameEn: 'Sauces & Condiments' });
    expect(parsed?.parentSegments.map((segment) => segment.sk)).toEqual(['Potraviny']);
  });
});
