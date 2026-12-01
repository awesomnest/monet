import { BadRequestException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { normalizeName } from '../item-mappings.service.js';
import { NORMALIZED_UNITS } from '../products.dto.js';

export const CATALOGUE_MAX_BYTES = 2 * 1024 * 1024;
const text = (length: number) => z.string().trim().min(1).max(length).refine((value) => !/\0/.test(value));
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,119}$/);
const unit = z.enum(NORMALIZED_UNITS);
const entrySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('category'), key, nameSk: text(100), nameEn: text(100), parent: key.nullable(), order: z.number().int().min(0).max(2_147_483_647) }),
  z.strictObject({ kind: z.literal('brand'), key, name: text(100) }),
  z.strictObject({ kind: z.literal('product'), key, name: text(200), brand: key.nullable(), category: key.nullable(), unit: unit.nullable() }),
  z.strictObject({
    kind: z.literal('variant'), key, name: text(100), product: key, unit,
    size: z.string().regex(/^\d{1,9}(?:\.\d{1,3})?$/).refine((value) => /[1-9]/.test(value)),
    barcode: text(100).nullable(),
  }),
  z.strictObject({ kind: z.literal('mapping'), key, name: text(200), shop: z.string().regex(/^\d{8}$/).nullable(), product: key, variant: key.nullable() }),
]);
const documentSchema = z.strictObject({ version: z.literal(1), entries: z.array(entrySchema).max(10_000) });

export type Entry = z.infer<typeof entrySchema>;
export type Document = z.infer<typeof documentSchema>;
export type EntryKind = Entry['kind'];

export function dependencies(entry: Entry): [string | null, EntryKind][] {
  switch (entry.kind) {
    case 'category': return [[entry.parent, 'category']];
    case 'product': return [[entry.brand, 'brand'], [entry.category, 'category']];
    case 'variant': return [[entry.product, 'product']];
    case 'mapping': return [[entry.product, 'product'], [entry.variant, 'variant']];
    default: return [];
  }
}

export function sortEntries(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => a.key.localeCompare(b.key, 'en'));
}

export function parseDocument(input: string): Document {
  if (Buffer.byteLength(input) > CATALOGUE_MAX_BYTES) throw new BadRequestException('CATALOGUE_TOO_LARGE');
  try {
    const parsed = documentSchema.parse(JSON.parse(input) as unknown);
    return validateDocument(parsed);
  } catch {
    throw new BadRequestException('INVALID_CATALOGUE');
  }
}

export function validateDocument(document: Document): Document {
  const entries = document.entries.map((entry): Entry => {
    if (entry.kind === 'mapping') return { ...entry, name: normalizeName(entry.name) };
    if (entry.kind === 'variant') return { ...entry, size: new Decimal(entry.size).toFixed(3) };
    return entry;
  });
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  if (byKey.size !== entries.length) throw new BadRequestException('INVALID_CATALOGUE');
  for (const entry of entries) {
    if (dependencies(entry).some(([id, kind]) => id !== null && (byKey.has(id) || entry.kind !== 'mapping') && byKey.get(id)?.kind !== kind)) {
      throw new BadRequestException('INVALID_CATALOGUE');
    }
    if (entry.kind === 'mapping' && entry.variant) {
      const variant = byKey.get(entry.variant);
      if (variant && (variant.kind !== 'variant' || variant.product !== entry.product)) throw new BadRequestException('INVALID_CATALOGUE');
    }
    if (entry.kind === 'category') {
      let current: Entry | undefined = entry;
      let depth = 0;
      while (current?.kind === 'category') {
        if (++depth > 3) throw new BadRequestException('INVALID_CATALOGUE');
        current = current.parent ? byKey.get(current.parent) : undefined;
      }
    }
  }
  return { version: 1, entries: sortEntries(entries) };
}

export function inDependencyOrder(document: Document): Entry[] {
  const pending = new Map(document.entries.map((entry) => [entry.key, entry]));
  const ordered: Entry[] = [];
  while (pending.size) {
    for (const [key, entry] of pending) {
      if (dependencies(entry).some(([id]) => id && pending.has(id))) continue;
      ordered.push(entry);
      pending.delete(key);
    }
  }
  return ordered;
}

export function renameReferences(entry: Entry, rename: (key: string) => string): Entry {
  const optional = (key: string | null) => key ? rename(key) : null;
  switch (entry.kind) {
    case 'category': return { ...entry, parent: optional(entry.parent) };
    case 'product': return { ...entry, brand: optional(entry.brand), category: optional(entry.category) };
    case 'variant': return { ...entry, product: rename(entry.product) };
    case 'mapping': return { ...entry, product: rename(entry.product), variant: optional(entry.variant) };
    default: return entry;
  }
}

export function identity(entry: Entry): string {
  switch (entry.kind) {
    case 'category': return JSON.stringify([entry.kind, entry.parent, normalizeName(entry.nameSk), normalizeName(entry.nameEn)]);
    case 'brand': return JSON.stringify([entry.kind, normalizeName(entry.name)]);
    case 'product': return JSON.stringify([entry.kind, entry.brand, normalizeName(entry.name)]);
    case 'variant': return JSON.stringify([entry.kind, entry.product, normalizeName(entry.name)]);
    case 'mapping': return JSON.stringify([entry.kind, entry.shop, normalizeName(entry.name)]);
  }
}

export const nameOf = (entry: Entry) => entry.kind === 'category' ? `${entry.nameSk} / ${entry.nameEn}` : entry.name;

export const same = (left: unknown, right: unknown) =>
  JSON.stringify(left, sortedObject) === JSON.stringify(right, sortedObject);

function sortedObject(_key: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const fields = Object.entries(value);
  return Object.fromEntries(fields.sort(([a], [b]) => a.localeCompare(b, 'en')));
}
