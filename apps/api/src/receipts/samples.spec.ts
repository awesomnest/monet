import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { itemsTotal, parseEkasaResponse } from './ekasa-parser.js';
import { normalizePrice } from './units.js';

/**
 * Runs the parser over the real eKasa files in the git-ignored `samples/` folder, when present.
 * Assertions use counts and booleans only. Nothing from the files is printed or compared by value.
 */
const dir = resolve(__dirname, '../../../../samples');
const files = existsSync(dir)
  ? readdirSync(dir).filter((f) => /^ekasa-.*\.json$/.test(f))
  : [];

describe.skipIf(files.length === 0)('real eKasa samples (local only)', () => {
  it.each(files)('%s parses, and the item sum equals the receipt total', (file) => {
    const body: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    const receipt = parseEkasaResponse(body);
    expect(receipt).not.toBeNull();
    expect(receipt!.uid).toMatch(/^O-[0-9A-F]{32}$/);
    expect(receipt!.items.length).toBeGreaterThan(0);
    expect(itemsTotal(receipt!.items).equals(receipt!.total)).toBe(true);
    expect(receipt!.reviewReasons).toEqual([]);
    for (const item of receipt!.items.filter((i) => i.kind === 'ITEM')) {
      const n = normalizePrice(item.rawName, item.quantity, item.totalPrice);
      if (n) expect(n.unitPrice.gt(0)).toBe(true);
    }
  });
});
