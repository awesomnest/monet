import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  allocateProportionally,
  detectInlineDiscountTarget,
  isTrailingLumpSumDiscount,
  validateManualAllocations,
  type ReceiptDiscountLineInput,
} from './discount-allocation.js';

const line = (
  id: string,
  position: number,
  rawName: string,
  kind: 'ITEM' | 'DISCOUNT',
  amount: string,
): ReceiptDiscountLineInput => ({
  id,
  position,
  rawName,
  kind,
  effectiveTotal: new Decimal(amount),
});

describe('discount-allocation', () => {
  it('auto-links an inline discount sitting directly beneath an item', () => {
    const items = [
      line('i1', 1, 'Maslo 250g', 'ITEM', '3.49'),
      line('d1', 2, 'Clubcard zľava', 'DISCOUNT', '-1.20'),
      line('i2', 3, 'Chlieb 500g', 'ITEM', '1.89'),
    ];
    const avail = new Map([
      ['i1', new Decimal('3.49')],
      ['i2', new Decimal('1.89')],
    ]);

    expect(detectInlineDiscountTarget(items[1]!, items, avail)).toBe('i1');
    expect(isTrailingLumpSumDiscount(items[1]!, items)).toBe(false);
  });

  it('auto-links a named discount at the end of the receipt to its unique matching item', () => {
    const items = [
      line('i1', 1, 'Maslo Rajo 250g', 'ITEM', '3.49'),
      line('i2', 2, 'Chlieb 500g', 'ITEM', '1.89'),
      line('d1', 3, 'Clubcard zľava Maslo Rajo', 'DISCOUNT', '-1.00'),
    ];
    const avail = new Map([
      ['i1', new Decimal('3.49')],
      ['i2', new Decimal('1.89')],
    ]);

    expect(detectInlineDiscountTarget(items[2]!, items, avail)).toBe('i1');
  });

  it('does NOT blindly auto-link a trailing lump-sum Tesco Clubcard line across multiple items', () => {
    const items = [
      line('i1', 1, 'Maslo 250g', 'ITEM', '3.49'),
      line('i2', 2, 'Káva 250g', 'ITEM', '6.99'),
      line('d1', 3, 'Clubcard zľava', 'DISCOUNT', '-3.20'),
    ];
    const avail = new Map([
      ['i1', new Decimal('3.49')],
      ['i2', new Decimal('6.99')],
    ]);

    expect(isTrailingLumpSumDiscount(items[2]!, items)).toBe(true);
    expect(detectInlineDiscountTarget(items[2]!, items, avail)).toBeNull();
  });

  it('auto-links a single-item receipt discount unambiguously', () => {
    const items = [
      line('i1', 1, 'Maslo 250g', 'ITEM', '3.49'),
      line('d1', 2, 'Clubcard zľava', 'DISCOUNT', '-1.20'),
    ];
    const avail = new Map([['i1', new Decimal('3.49')]]);

    expect(detectInlineDiscountTarget(items[1]!, items, avail)).toBe('i1');
  });

  it('allocates lump-sum discounts proportionally with exact cent conservation', () => {
    const result = allocateProportionally(new Decimal('1.00'), [
      { id: 'i1', availableNet: new Decimal('3.33') },
      { id: 'i2', availableNet: new Decimal('3.33') },
      { id: 'i3', availableNet: new Decimal('3.34') },
    ]);

    const sum = result.reduce((acc, r) => acc.plus(r.amount), new Decimal(0));
    expect(sum.toFixed(2)).toBe('1.00');
    expect(result.map((r) => [r.targetItemId, r.amount.toFixed(2)])).toEqual([
      ['i1', '0.33'],
      ['i2', '0.33'],
      ['i3', '0.34'],
    ]);
  });

  it('caps proportional allocation at each item available net price', () => {
    const result = allocateProportionally(new Decimal('5.00'), [
      { id: 'i1', availableNet: new Decimal('1.00') },
      { id: 'i2', availableNet: new Decimal('2.50') },
    ]);

    const sum = result.reduce((acc, r) => acc.plus(r.amount), new Decimal(0));
    expect(sum.toFixed(2)).toBe('3.50');
    expect(result.map((r) => [r.targetItemId, r.amount.toFixed(2)])).toEqual([
      ['i1', '1.00'],
      ['i2', '2.50'],
    ]);
  });

  it('validates manual per-item allocations and rejects over-allocation or negative net', () => {
    const avail = new Map([
      ['i1', new Decimal('3.49')],
      ['i2', new Decimal('6.99')],
    ]);

    expect(
      validateManualAllocations(
        new Decimal('3.20'),
        [
          { targetItemId: 'i1', amount: '1.20' },
          { targetItemId: 'i2', amount: '2.00' },
        ],
        avail,
      ),
    ).toMatchObject({ ok: true });

    expect(
      validateManualAllocations(
        new Decimal('3.20'),
        [
          { targetItemId: 'i1', amount: '2.00' },
          { targetItemId: 'i2', amount: '2.00' },
        ],
        avail,
      ),
    ).toMatchObject({ ok: false });

    expect(
      validateManualAllocations(
        new Decimal('5.00'),
        [{ targetItemId: 'i1', amount: '4.00' }],
        avail,
      ),
    ).toMatchObject({ ok: false });
  });
});
