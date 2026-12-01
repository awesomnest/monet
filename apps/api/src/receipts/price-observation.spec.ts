import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { effectiveLineTotal, normalizedPriceObservation } from './price-observation.js';

describe('price-observation', () => {
  it('deducts allocated Clubcard discounts from effective line total and normalized unit price', () => {
    const line = {
      rawName: 'Maslo 250g',
      quantity: new Decimal('1'),
      totalPrice: new Decimal('3.49'),
      reviewedTotalPrice: null,
      productVariant: null,
      receivedDiscounts: [{ amount: new Decimal('1.20') }],
    };

    expect(effectiveLineTotal(line).toFixed(2)).toBe('2.29');
    const obs = normalizedPriceObservation(line, 'KG');
    expect(obs?.unit).toBe('KG');
    // 2.29 / 0.25 kg = 9.16 EUR/kg (instead of 13.96 EUR/kg pre-discount)
    expect(obs?.unitPrice.toFixed(2)).toBe('9.16');
  });

  it('returns null when discount reduces item net price to zero or below', () => {
    const line = {
      rawName: 'Mlieko 1L',
      quantity: new Decimal('1'),
      totalPrice: new Decimal('1.00'),
      reviewedTotalPrice: null,
      productVariant: null,
      receivedDiscounts: [{ amount: new Decimal('1.00') }],
    };

    expect(effectiveLineTotal(line).toFixed(2)).toBe('0.00');
    expect(normalizedPriceObservation(line, 'L')).toBeNull();
  });
});
