import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { evaluateRulesAgainstObservation, type ActivePriceAlertRule } from './price-warnings.js';

const baseSettings = { thresholdPercent: 30, historySize: 10 };
const history = [new Decimal('10.00'), new Decimal('10.00'), new Decimal('10.00')];
const historyIds = ['r1', 'r2', 'r3'];

describe('evaluateRulesAgainstObservation', () => {
  it('triggers MAX_PRICE ceiling without requiring purchase history', () => {
    const productRules: ActivePriceAlertRule[] = [
      {
        id: 'rule-max', kind: 'MAX_PRICE', productId: 'butter', categoryId: null,
        unit: 'KG', targetUnitPrice: '12.0000', thresholdPercent: null, direction: null,
      },
    ];
    const result = evaluateRulesAgainstObservation({
      productId: 'butter', productVariantId: null, unit: 'KG', unitPrice: new Decimal('12.50'),
      productRules, categoryRules: [], settings: baseSettings, historyValues: [], historyReceiptIds: [],
    });
    expect(result).toMatchObject({
      ruleId: 'rule-max',
      ruleKind: 'MAX_PRICE',
      targetUnitPrice: '12.0000',
      unitPrice: '12.5000',
      direction: 'UP',
      historyReceiptIds: [],
    });
  });

  it('triggers MIN_PRICE bargain alert at or below target unit price', () => {
    const productRules: ActivePriceAlertRule[] = [
      {
        id: 'rule-min', kind: 'MIN_PRICE', productId: 'coffee', categoryId: null,
        unit: 'KG', targetUnitPrice: '14.0000', thresholdPercent: null, direction: null,
      },
    ];
    const result = evaluateRulesAgainstObservation({
      productId: 'coffee', productVariantId: null, unit: 'KG', unitPrice: new Decimal('13.50'),
      productRules, categoryRules: [], settings: baseSettings, historyValues: [], historyReceiptIds: [],
    });
    expect(result).toMatchObject({
      ruleId: 'rule-min',
      ruleKind: 'MIN_PRICE',
      targetUnitPrice: '14.0000',
      unitPrice: '13.5000',
      direction: 'DOWN',
      historyReceiptIds: [],
    });
  });

  it('suppresses category and global warnings when a product MUTE rule exists', () => {
    const productRules: ActivePriceAlertRule[] = [
      {
        id: 'rule-mute', kind: 'MUTE', productId: 'salt', categoryId: null,
        unit: null, targetUnitPrice: null, thresholdPercent: null, direction: null,
      },
    ];
    const categoryRules: ActivePriceAlertRule[] = [
      {
        id: 'cat-pct', kind: 'PERCENT_CHANGE', productId: null, categoryId: 'pantry',
        unit: null, targetUnitPrice: null, thresholdPercent: 10, direction: 'BOTH',
      },
    ];
    const result = evaluateRulesAgainstObservation({
      productId: 'salt', productVariantId: null, unit: 'KG', unitPrice: new Decimal('20.00'),
      productRules, categoryRules, settings: baseSettings, historyValues: history, historyReceiptIds: historyIds,
    });
    expect(result).toBeNull();
  });

  it('enforces directional UP-only category PERCENT_CHANGE rule over global BOTH fallback', () => {
    const categoryRules: ActivePriceAlertRule[] = [
      {
        id: 'dairy-up', kind: 'PERCENT_CHANGE', productId: null, categoryId: 'dairy',
        unit: null, targetUnitPrice: null, thresholdPercent: 15, direction: 'UP',
      },
    ];
    // +20% rise triggers category UP rule
    const rise = evaluateRulesAgainstObservation({
      productId: 'milk', productVariantId: null, unit: 'L', unitPrice: new Decimal('12.00'),
      productRules: [], categoryRules, settings: baseSettings, historyValues: history, historyReceiptIds: historyIds,
    });
    expect(rise).toMatchObject({ ruleId: 'dairy-up', ruleKind: 'PERCENT_CHANGE', direction: 'UP', thresholdPercent: 15 });

    // -50% drop does NOT trigger UP-only category rule (and does not fall through to global 30% BOTH)
    const drop = evaluateRulesAgainstObservation({
      productId: 'milk', productVariantId: null, unit: 'L', unitPrice: new Decimal('5.00'),
      productRules: [], categoryRules, settings: baseSettings, historyValues: history, historyReceiptIds: historyIds,
    });
    expect(drop).toBeNull();
  });

  it('falls back to global priceWarnings settings when no custom rules match', () => {
    const result = evaluateRulesAgainstObservation({
      productId: 'bread', productVariantId: null, unit: 'PIECE', unitPrice: new Decimal('14.00'),
      productRules: [], categoryRules: [], settings: baseSettings, historyValues: history, historyReceiptIds: historyIds,
    });
    expect(result).toMatchObject({
      productId: 'bread',
      unitPrice: '14.0000',
      medianUnitPrice: '10.0000',
      purchaseCount: 3,
      historyReceiptIds: historyIds,
    });
    expect(result?.ruleId).toBeUndefined();
  });
});
