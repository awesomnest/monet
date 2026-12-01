import type { Document, Entry, EntryKind } from './catalogue-document.js';
import { dependencies, identity, inDependencyOrder, nameOf, renameReferences, same } from './catalogue-document.js';

export interface CatalogueRecord {
  id: string;
  entry: Entry;
  active: boolean;
  manual?: boolean;
}

export type Choice = { key: string; action: 'KEEP_MINE' | 'USE_THEIRS' | 'SKIP' | 'ADOPT'; entityId?: string };
export type Change = 'ADD' | 'UPDATE' | 'UNCHANGED' | 'KEEP_LOCAL' | 'CONFLICT' | 'SKIP';
export interface MergeEntry {
  remote: Entry;
  record?: CatalogueRecord;
  local?: Entry;
  base?: Entry;
  change: Change;
  action: 'ADD' | 'UPDATE' | 'KEEP' | 'SKIP';
  reason?: string;
  candidates?: { id: string; name: string }[];
  effectiveChange?: { previous: string; next: string };
}

export function mergePlan(
  source: Document, records: CatalogueRecord[], bases: Map<string, Entry>, choices: Map<string, Choice>,
): MergeEntry[] {
  const ordered = inDependencyOrder(source);
  const recordByKey = new Map(records.map((record) => [record.entry.key, record]));
  const byIdentity = new Map<string, CatalogueRecord[]>();
  for (const record of records) {
    if (!record.active) continue;
    const signature = identity(record.entry);
    const matches = byIdentity.get(signature) ?? [];
    matches.push(record);
    byIdentity.set(signature, matches);
  }
  const signatures = new Map<string, string>();
  const competing = new Map<string, number>();
  for (const entry of ordered) {
    const signature = identity(renameReferences(entry, (key) => signatures.get(key) ?? key));
    signatures.set(entry.key, signature);
    competing.set(signature, (competing.get(signature) ?? 0) + 1);
  }

  const plan: MergeEntry[] = [];
  const adopted = new Map<string, string>();
  const resolved = new Map<string, MergeEntry>();
  for (const remote of ordered) {
    const choice = choices.get(remote.key);
    const base = bases.get(remote.key);
    let row: MergeEntry = { remote, base, change: 'ADD', action: 'ADD' };
    const blocked = dependencies(remote).some(([key]) => key !== null && (!resolved.has(key) || resolved.get(key)?.action === 'SKIP'));
    const intended = renameReferences(remote, (key) => resolved.get(key)?.record?.entry.key ?? key);
    const matches = byIdentity.get(identity(intended)) ?? [];
    const linked = recordByKey.get(remote.key);
    const eligible = matches.filter((record) => !bases.has(record.entry.key) && !adopted.has(record.entry.key));
    const contested = (competing.get(signatures.get(remote.key)!) ?? 0) > 1;
    const needsChoice = !linked && (matches.length > 1 || eligible.length !== matches.length || contested);
    let record: CatalogueRecord | undefined = linked ?? eligible[0];
    if ((base && base.kind !== remote.kind) || (linked && linked.entry.kind !== remote.kind)) {
      row = { ...row, change: 'SKIP', action: 'SKIP', reason: 'KEY_KIND' };
    } else if (blocked || choice?.action === 'SKIP') {
      row = { ...row, change: 'SKIP', action: 'SKIP', reason: blocked ? 'DEPENDENCY' : 'USER' };
    } else if (needsChoice) {
      record = eligible.find((candidate) => choice?.action === 'ADOPT' && candidate.id === choice.entityId);
      if (!record) {
        row = { ...row, change: 'CONFLICT', action: 'SKIP', reason: 'ADOPTION',
          candidates: eligible.map(({ id, entry }) => ({ id, name: nameOf(entry) })) };
      }
    }
    if (row.action !== 'SKIP' && record) {
      const local = renameReferences({ ...record.entry, key: remote.key }, (key) => adopted.get(key) ?? key);
      row = { ...row, record, local };
      if (!record.active) {
        row = { ...row, change: 'SKIP', action: 'SKIP', reason: 'INACTIVE' };
      } else if (local.kind === 'variant' && remote.kind === 'variant' && local.product !== remote.product) {
        row = { ...row, change: 'SKIP', action: 'SKIP', reason: 'VARIANT_PARENT' };
      } else if (same(local, remote)) {
        row = { ...row, change: 'UNCHANGED', action: 'KEEP' };
      } else if (record.manual) {
        row = { ...row, change: 'KEEP_LOCAL', action: 'KEEP', reason: 'MANUAL' };
      } else if (same(base, remote)) {
        row = { ...row, change: 'KEEP_LOCAL', action: 'KEEP' };
      } else if (same(base, local)) {
        row = { ...row, change: 'UPDATE', action: 'UPDATE' };
      } else {
        row = { ...row, change: 'CONFLICT', action: choice?.action === 'USE_THEIRS' ? 'UPDATE' : 'KEEP', reason: 'EDIT' };
      }
      if (row.action !== 'SKIP') adopted.set(record.entry.key, remote.key);
    }
    resolved.set(remote.key, row);
    plan.push(row);
  }

  // Describe the effective changes on later imports when a new shop rule overrides a fallback.
  const globals = new Map(records.flatMap(({ entry, active }) => entry.kind === 'mapping' && !entry.shop && active ? [[entry.name, entry] as const] : []));
  const sourceByKey = new Map(source.entries.map((entry) => [entry.key, entry]));
  const targetName = (key: string, local: boolean) => {
    const entry = local ? recordByKey.get(key)?.entry : sourceByKey.get(key);
    return entry ? nameOf(entry) : key;
  };
  for (const row of plan) {
    if (row.remote.kind !== 'mapping' || !row.remote.shop || !['ADD', 'UPDATE'].includes(row.action)) continue;
    const prior = byIdentity.get(identity(row.remote))?.[0]?.entry ?? globals.get(row.remote.name);
    if (prior?.kind !== 'mapping') continue;
    const next = row.remote.product;
    const current = adopted.get(prior.product) ?? prior.product;
    const variant = prior.variant ? adopted.get(prior.variant) ?? prior.variant : null;
    if (current !== next || variant !== row.remote.variant) {
      const label = (product: string, variant: string | null, local: boolean) =>
        [targetName(product, local), variant && targetName(variant, local)].filter(Boolean).join(' · ');
      row.effectiveChange = {
        previous: label(prior.product, prior.variant, true), next: label(next, row.remote.variant, false),
      };
    }
  }
  return plan;
}

export function sendableDocument(source: Document | null, records: CatalogueRecord[], bases: Map<string, Entry>): Document {
  const incoming = source ? mergePlan(source, records, bases, new Map()) : [];
  const aliases = new Map(incoming.flatMap((row) =>
    row.record && row.action !== 'SKIP' ? [[row.record.entry.key, row.remote.key] as const] : [],
  ));
  const merged = new Map(source?.entries.map((entry) => [entry.key, entry]));
  for (const record of records) {
    if (!record.active) continue;
    const key = aliases.get(record.entry.key) ?? record.entry.key;
    const local = renameReferences({ ...record.entry, key }, (id) => aliases.get(id) ?? id);
    const base = bases.get(key);
    const remote = merged.get(key);
    if (remote && same(base, local)) continue;
    if (incoming.some((row) => row.reason === 'ADOPTION' && identity(row.remote) === identity(local))) continue;
    merged.set(key, local);
  }
  // Drop local entries with an inactive or unavailable dependency. Source removals are ignored.
  let changed: boolean;
  do {
    changed = false;
    for (const [key, entry] of merged) {
      if (dependencies(entry).some(([id, kind]: [string | null, EntryKind]) => id && merged.get(id)?.kind !== kind)) {
        merged.delete(key);
        changed = true;
      }
    }
  } while (changed);
  return { version: 1, entries: [...merged.values()] };
}
