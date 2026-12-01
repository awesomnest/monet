import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { normalizePrice, sizeFromName } from './units.js';

const d = (s: string) => new Decimal(s);

describe('sizeFromName', () => {
  it.each([
    ['TS Mozzar.str. 200 g', '0.2', 'KG'],
    ['K.nugat.krém 400g', '0.4', 'KG'],
    ['TFF bezl.UHT ml.1l', '1', 'L'],
    ['TS Smot.kyslá 200ml', '0.2', 'L'],
    ['BAL vajc.podst.10ks', '10', 'PIECE'],
    ['Mlieko 1,5 l', '1.5', 'L'],
    ['Jogurt 2 dl', '0.2', 'L'],
    ['Múka 1 KG', '1', 'KG'],
  ])('%s', (name, amount, unit) => {
    const size = sizeFromName(name);
    expect(size?.unit).toBe(unit);
    expect(size?.amount.toString()).toBe(amount);
  });

  it('returns null when there is no size', () => {
    expect(sizeFromName('Manganistan draselný')).toBeNull();
    expect(sizeFromName('MRKVA VAZ')).toBeNull();
    expect(sizeFromName('')).toBeNull();
  });

  it('does not read codes glued to letters or digits', () => {
    expect(sizeFromName('Papier A4')).toBeNull();
    expect(sizeFromName('Kód X5g')).toBeNull();
    expect(sizeFromName('Kód 5gx')).toBeNull();
  });

  it('reads the pack size after a paper format', () => {
    const size = sizeFromName('Papier A4/10 ks');
    expect(size?.unit).toBe('PIECE');
    expect(size?.amount.toString()).toBe('10');
  });

  it('ignores zero sizes', () => {
    expect(sizeFromName('Test 0 g')).toBeNull();
  });
});

describe('normalizePrice', () => {
  it('multiplies quantity by the size in the name', () => {
    const r = normalizePrice('TFF bezl.UHT ml.1l', d('12'), d('11.4'));
    expect(r?.unit).toBe('L');
    expect(r?.quantity.toString()).toBe('12');
    expect(r?.unitPrice.toString()).toBe('0.95');
  });

  it('converts grams to kilograms', () => {
    const r = normalizePrice('TS Mozzar.str. 200 g', d('1'), d('1.49'));
    expect(r?.unit).toBe('KG');
    expect(r?.unitPrice.toString()).toBe('7.45');
  });

  it('treats a fractional quantity without a size as kilograms', () => {
    const r = normalizePrice('Mrkva', d('0.412'), d('3.67'));
    expect(r?.unit).toBe('KG');
    expect(r?.unitPrice.toString()).toBe('8.9078');
  });

  it('stays empty for a whole quantity without a size', () => {
    expect(normalizePrice('Manganistan draselný', d('1'), d('2.5'))).toBeNull();
  });

  it('stays empty for a fractional quantity with a size (ambiguous)', () => {
    expect(normalizePrice('Syr 200 g', d('0.5'), d('2.5'))).toBeNull();
  });

  it('stays empty for zero or negative quantities and prices', () => {
    expect(normalizePrice('Mlieko 1l', d('0'), d('1'))).toBeNull();
    expect(normalizePrice('Mlieko 1l', d('1'), d('-1'))).toBeNull();
  });
});
