export interface PlannedCategorySpec {
  nameSk: string;
  nameEn: string;
  defaultParents?: readonly string[];
}

// Canonical bilingual pairs and default hierarchy paths so AI suggestions and
// automatic category creation resolve consistent Slovak/English categories cleanly.
export const PLANNED_CATEGORY_TAXONOMY: readonly PlannedCategorySpec[] = [
  { nameSk: 'Potraviny', nameEn: 'Groceries' },
  { nameSk: 'Ovocie', nameEn: 'Fruit', defaultParents: ['Potraviny'] },
  { nameSk: 'Zelenina', nameEn: 'Vegetables', defaultParents: ['Potraviny'] },
  { nameSk: 'Mäso', nameEn: 'Meat', defaultParents: ['Potraviny'] },
  { nameSk: 'Mliečne výrobky', nameEn: 'Dairy', defaultParents: ['Potraviny'] },
  { nameSk: 'Mlieko a smotana', nameEn: 'Milk & Cream', defaultParents: ['Potraviny', 'Mliečne výrobky'] },
  { nameSk: 'Syry', nameEn: 'Cheese', defaultParents: ['Potraviny', 'Mliečne výrobky'] },
  { nameSk: 'Jogurty a dezerty', nameEn: 'Yogurt & Dairy Desserts', defaultParents: ['Potraviny', 'Mliečne výrobky'] },
  { nameSk: 'Maslo a tuky', nameEn: 'Butter & Fats', defaultParents: ['Potraviny', 'Mliečne výrobky'] },
  { nameSk: 'Pečivo', nameEn: 'Bakery', defaultParents: ['Potraviny'] },
  { nameSk: 'Vajcia', nameEn: 'Eggs', defaultParents: ['Potraviny'] },
  { nameSk: 'Ryby a morské plody', nameEn: 'Fish & Seafood', defaultParents: ['Potraviny'] },
  { nameSk: 'Údeniny a lahôdky', nameEn: 'Deli & Cold Cuts', defaultParents: ['Potraviny'] },
  { nameSk: 'Nápoje', nameEn: 'Beverages', defaultParents: ['Potraviny'] },
  { nameSk: 'Voda a nealko', nameEn: 'Water & Soft Drinks', defaultParents: ['Potraviny', 'Nápoje'] },
  { nameSk: 'Džúsy', nameEn: 'Juices', defaultParents: ['Potraviny', 'Nápoje'] },
  { nameSk: 'Káva a čaj', nameEn: 'Coffee & Tea', defaultParents: ['Potraviny', 'Nápoje'] },
  { nameSk: 'Alkohol', nameEn: 'Alcohol', defaultParents: ['Potraviny', 'Nápoje'] },
  { nameSk: 'Trvanlivé potraviny', nameEn: 'Pantry & Dry Goods', defaultParents: ['Potraviny'] },
  { nameSk: 'Omáčky a dochucovadlá', nameEn: 'Sauces & Condiments', defaultParents: ['Potraviny'] },
  { nameSk: 'Sladkosti a pochutiny', nameEn: 'Sweets & Snacks', defaultParents: ['Potraviny'] },
  { nameSk: 'Mrazené potraviny', nameEn: 'Frozen Foods', defaultParents: ['Potraviny'] },
  { nameSk: 'Hotové jedlá', nameEn: 'Prepared Meals', defaultParents: ['Potraviny'] },
  { nameSk: 'Bývanie', nameEn: 'Housing' },
  { nameSk: 'Domácnosť a čistenie', nameEn: 'Household & Cleaning', defaultParents: ['Bývanie'] },
  { nameSk: 'Dom a záhrada', nameEn: 'Home & Garden', defaultParents: ['Bývanie'] },
  { nameSk: 'Doprava', nameEn: 'Transport' },
  { nameSk: 'Pohonné hmoty', nameEn: 'Fuel', defaultParents: ['Doprava'] },
  { nameSk: 'Verejná doprava a parkovanie', nameEn: 'Public Transit & Parking', defaultParents: ['Doprava'] },
  { nameSk: 'Zdravie', nameEn: 'Health' },
  { nameSk: 'Lekáreň', nameEn: 'Pharmacy', defaultParents: ['Zdravie'] },
  { nameSk: 'Zábava', nameEn: 'Entertainment' },
  { nameSk: 'Oblečenie', nameEn: 'Clothing' },
  { nameSk: 'Deti', nameEn: 'Children' },
  { nameSk: 'Detská výživa', nameEn: 'Baby Food', defaultParents: ['Deti'] },
  { nameSk: 'Plienky a starostlivosť', nameEn: 'Diapers & Baby Care', defaultParents: ['Deti'] },
  { nameSk: 'Hračky', nameEn: 'Toys', defaultParents: ['Deti'] },
  { nameSk: 'Dary', nameEn: 'Gifts' },
  { nameSk: 'Ostatné', nameEn: 'Other' },
  { nameSk: 'Drogéria', nameEn: 'Personal Care' },
  { nameSk: 'Kozmetika a hygiena', nameEn: 'Cosmetics & Hygiene', defaultParents: ['Drogéria'] },
  { nameSk: 'Domáce zvieratá', nameEn: 'Pets' },
  { nameSk: 'Krmivo pre zvieratá', nameEn: 'Pet Food', defaultParents: ['Domáce zvieratá'] },
];

const TAXONOMY_BY_NAME = new Map<string, PlannedCategorySpec>(
  PLANNED_CATEGORY_TAXONOMY.flatMap((entry) => [
    [entry.nameSk.toLowerCase(), entry] as const,
    [entry.nameEn.toLowerCase(), entry] as const,
  ]),
);

export function lookupPlannedCategory(name: string): PlannedCategorySpec | undefined {
  return TAXONOMY_BY_NAME.get(name.trim().toLowerCase());
}

export interface ParsedCategorySegment {
  sk: string;
  en: string;
  display: string;
  candidates: string[];
  defaultParents: readonly string[];
}

export function splitCategoryPath(value: string): string[] {
  return value
    .split('>')
    .map((segment) => segment.trim())
    .filter(Boolean);
}

export function parseBilingualCategorySegment(segment: string): ParsedCategorySegment | null {
  const trimmed = segment.trim().slice(0, 100);
  if (!trimmed) return null;

  const bilingualParts = trimmed
    .split(/\s+\/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (bilingualParts.length === 2) {
    const [left, right] = bilingualParts as [string, string];
    const planned = lookupPlannedCategory(left) ?? lookupPlannedCategory(right);
    return {
      sk: (planned?.nameSk ?? left).slice(0, 100),
      en: (planned?.nameEn ?? right).slice(0, 100),
      display: planned ? planned.nameSk : left,
      candidates: [...new Set([trimmed, left, right, ...(planned ? [planned.nameSk, planned.nameEn] : [])])],
      defaultParents: planned?.defaultParents ?? [],
    };
  }

  const planned = lookupPlannedCategory(trimmed);
  return {
    sk: (planned?.nameSk ?? trimmed).slice(0, 100),
    en: (planned?.nameEn ?? trimmed).slice(0, 100),
    display: trimmed,
    candidates: [...new Set([trimmed, ...(planned ? [planned.nameSk, planned.nameEn] : [])])],
    defaultParents: planned?.defaultParents ?? [],
  };
}

export interface ParsedCategorySuggestion {
  nameSk: string;
  nameEn: string;
  displayName: string;
  leafCandidates: string[];
  parentSegments: ParsedCategorySegment[];
}

export function parseCategorySuggestion({
  name,
  nameSk,
  nameEn,
  parentName,
}: {
  name?: string | null;
  nameSk?: string | null;
  nameEn?: string | null;
  parentName?: string | null;
}): ParsedCategorySuggestion | null {
  const explicitParents = parentName?.trim() ? splitCategoryPath(parentName) : [];

  const splitLeaf = (value?: string | null) => {
    if (!value?.trim()) return { prefix: [] as string[], leaf: null as string | null };
    const segments = splitCategoryPath(value);
    if (!segments.length) return { prefix: [], leaf: null };
    return { prefix: segments.slice(0, -1), leaf: segments.at(-1)! };
  };

  const parsedName = splitLeaf(name);
  const parsedSk = splitLeaf(nameSk);
  const parsedEn = splitLeaf(nameEn);

  const leafSkParsed = parsedSk.leaf ? parseBilingualCategorySegment(parsedSk.leaf) : null;
  const leafEnParsed = parsedEn.leaf ? parseBilingualCategorySegment(parsedEn.leaf) : null;
  const leafNameParsed = parsedName.leaf ? parseBilingualCategorySegment(parsedName.leaf) : null;

  const fallback = leafNameParsed ?? leafSkParsed ?? leafEnParsed;
  if (!fallback) return null;

  const sk = (leafSkParsed?.sk ?? leafNameParsed?.sk ?? leafEnParsed?.sk ?? fallback.sk).trim().slice(0, 100);
  const en = (leafEnParsed?.en ?? leafNameParsed?.en ?? leafSkParsed?.en ?? fallback.en).trim().slice(0, 100);
  if (!sk || !en) return null;

  const leafCandidates = [...new Set([
    ...(leafNameParsed?.candidates ?? []),
    ...(leafSkParsed?.candidates ?? []),
    ...(leafEnParsed?.candidates ?? []),
    sk,
    en,
  ])];

  const inlineParents = parsedName.prefix.length
    ? parsedName.prefix
    : (parsedSk.prefix.length ? parsedSk.prefix : parsedEn.prefix);
  const plannedParents = [leafSkParsed, leafEnParsed, leafNameParsed]
    .find((entry) => entry && entry.defaultParents.length > 0)?.defaultParents ?? [];
  const rawParents = explicitParents.length
    ? explicitParents
    : (inlineParents.length ? inlineParents : [...plannedParents]);

  const parentSegments = rawParents
    .map(parseBilingualCategorySegment)
    .filter((segment): segment is ParsedCategorySegment => segment !== null);

  return {
    nameSk: sk,
    nameEn: en,
    displayName: (leafNameParsed?.display ?? sk).slice(0, 100),
    leafCandidates,
    parentSegments,
  };
}
