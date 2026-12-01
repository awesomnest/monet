import { describe, expect, it } from 'vitest';
import { EkasaParseError, itemsTotal, parseEkasaResponse, parseIssueDate } from './ekasa-parser.js';

const UID = 'O-0123456789ABCDEF0123456789ABCDEF';

/** Synthetic response. Same shape as the real one, invented values. */
function response(overrides: Record<string, unknown> = {}, items?: unknown[]) {
  return {
    returnValue: 0,
    receipt: {
      receiptId: UID,
      ico: '12345678',
      issueDate: '15.03.2026 14:05:09',
      totalPrice: 5.9,
      type: 'PD',
      cashRegisterCode: '88812345678900001',
      items: items ?? [
        { name: 'Mlieko 1l          ', itemType: 'K', quantity: 2, price: 2.4, vatRate: 5 },
        { name: 'Chlieb 500g', itemType: 'K', quantity: 1, price: 3.5, vatRate: 5.0 },
      ],
      organization: {
        ico: '12345678',
        name: ' Test Obchod s.r.o. ',
        streetName: 'Hlavná',
        propertyRegistrationNumber: '12',
        buildingNumber: null,
        municipality: 'Košice',
        postalCode: '04001',
      },
      unit: {
        streetName: 'Vedľajšia',
        propertyRegistrationNumber: '7',
        buildingNumber: '3',
        municipality: 'Prešov',
        postalCode: '08001',
        name: null,
      },
      ...overrides,
    },
  };
}

describe('parseIssueDate', () => {
  it('reads winter time as UTC+1', () => {
    const r = parseIssueDate('15.01.2026 23:30:00');
    expect(r.issuedAt.toISOString()).toBe('2026-01-15T22:30:00.000Z');
    expect(r.occurredOn).toBe('2026-01-15');
  });

  it('reads summer time as UTC+2 and keeps the local calendar date', () => {
    const r = parseIssueDate('15.07.2026 00:10:00');
    expect(r.issuedAt.toISOString()).toBe('2026-07-14T22:10:00.000Z');
    expect(r.occurredOn).toBe('2026-07-15');
  });

  it('keeps the local date across the spring and autumn clock changes', () => {
    // 29 March 2026: 02:00 jumps to 03:00. 25 October 2026: 03:00 falls back to 02:00.
    expect(parseIssueDate('29.03.2026 01:59:59').issuedAt.toISOString()).toBe('2026-03-29T00:59:59.000Z');
    expect(parseIssueDate('29.03.2026 03:00:00').issuedAt.toISOString()).toBe('2026-03-29T01:00:00.000Z');
    expect(parseIssueDate('25.10.2026 04:00:00').issuedAt.toISOString()).toBe('2026-10-25T03:00:00.000Z');
    expect(parseIssueDate('31.12.2026 23:59:59').occurredOn).toBe('2026-12-31');
  });

  it('rejects malformed and impossible dates', () => {
    for (const bad of ['2026-03-15 10:00:00', '31.02.2026 10:00:00', '15.03.2026 25:00:00', '', '15.03.2026']) {
      expect(() => parseIssueDate(bad)).toThrow(EkasaParseError);
    }
  });
});

describe('parseEkasaResponse', () => {
  it('parses a receipt', () => {
    const r = parseEkasaResponse(response());
    expect(r).not.toBeNull();
    expect(r!.uid).toBe(UID);
    expect(r!.ico).toBe('12345678');
    expect(r!.merchantName).toBe('Test Obchod s.r.o.');
    expect(r!.total.toString()).toBe('5.9');
    expect(r!.occurredOn).toBe('2026-03-15');
    expect(r!.receiptType).toBe('PD');
    expect(r!.reviewReasons).toEqual([]);
    expect(r!.items).toHaveLength(2);
  });

  it('trims names, derives unit price and keeps the line total as printed', () => {
    const [first] = parseEkasaResponse(response())!.items;
    expect(first.rawName).toBe('Mlieko 1l');
    expect(first.quantity.toString()).toBe('2');
    expect(first.totalPrice.toString()).toBe('2.4');
    expect(first.unitPrice!.toString()).toBe('1.2');
    expect(first.kind).toBe('ITEM');
    expect(first.position).toBe(1);
  });

  it('uses the store address, not the head office', () => {
    const r = parseEkasaResponse(response())!;
    expect(r.location).toEqual({
      street: 'Vedľajšia',
      number: '7/3',
      municipality: 'Prešov',
      postalCode: '08001',
    });
  });

  it('has no location when the unit is missing', () => {
    expect(parseEkasaResponse(response({ unit: null }))!.location).toBeNull();
  });

  it('turns Z lines into DISCOUNT with a negative price', () => {
    const r = parseEkasaResponse(
      response({ totalPrice: 4.9 }, [
        { name: 'Syr 200g', itemType: 'K', quantity: 1, price: 5.9, vatRate: 19 },
        { name: 'CC Syr', itemType: 'Z', quantity: 1, price: -1, vatRate: 19 },
      ]),
    )!;
    expect(r.items[1].kind).toBe('DISCOUNT');
    expect(r.items[1].totalPrice.toString()).toBe('-1');
    expect(itemsTotal(r.items).equals(r.total)).toBe(true);
  });

  it('adds decimals exactly (no floating point drift)', () => {
    const r = parseEkasaResponse(
      response({ totalPrice: 0.3 }, [
        { name: 'A', itemType: 'K', quantity: 1, price: 0.1, vatRate: 20 },
        { name: 'B', itemType: 'K', quantity: 1, price: 0.2, vatRate: 20 },
      ]),
    )!;
    expect(itemsTotal(r.items).toString()).toBe('0.3');
    expect(itemsTotal(r.items).equals(r.total)).toBe(true);
  });

  it('keeps three-decimal quantities of weighed goods', () => {
    const r = parseEkasaResponse(
      response({ totalPrice: 3.67 }, [
        { name: 'Mrkva', itemType: 'K', quantity: 0.412, price: 3.67, vatRate: 5 },
      ]),
    )!;
    expect(r.items[0].quantity.toString()).toBe('0.412');
    expect(r.items[0].unitPrice!.toString()).toBe('8.9078');
  });

  it('flags an unsupported receipt type and unknown item types', () => {
    const r = parseEkasaResponse(
      response({ type: 'XX' }, [{ name: 'A', itemType: 'Q', quantity: 1, price: 5.9, vatRate: 5 }]),
    )!;
    expect(r.reviewReasons).toEqual(['UNSUPPORTED_RECEIPT_TYPE', 'UNKNOWN_ITEM_TYPE']);
  });

  it('keeps a weighed item priced per 100 g as printed, with the line total as the truth', () => {
    const r = parseEkasaResponse(
      response({ totalPrice: 1.89 }, [
        { name: 'Šunka 100g', itemType: 'K', quantity: 0.215, price: 1.89, vatRate: 20 },
      ]),
    )!;
    expect(r.items[0].quantity.toString()).toBe('0.215');
    expect(r.items[0].totalPrice.toString()).toBe('1.89');
    expect(r.items[0].unitPrice!.toString()).toBe('8.7907');
    expect(r.reviewReasons).toEqual([]);
  });

  it('accepts a deposit refund line (negative price, item type Z) as a discount', () => {
    const r = parseEkasaResponse(
      response({ totalPrice: 1.4 }, [
        { name: 'Pivo 0,5l', itemType: 'K', quantity: 1, price: 1.5, vatRate: 20 },
        { name: 'Zálohovaná fľaša', itemType: 'Z', quantity: 1, price: -0.1, vatRate: 20 },
      ]),
    )!;
    expect(r.items.map((i) => i.kind)).toEqual(['ITEM', 'DISCOUNT']);
    expect(itemsTotal(r.items).equals(r.total)).toBe(true);
    expect(r.reviewReasons).toEqual([]);
  });

  it('flags every receipt type other than PD, and lists the reason once', () => {
    for (const type of ['ST', 'VP', 'xx', '']) {
      const r = parseEkasaResponse(response({ type }))!;
      expect(r.receiptType).toBe(type);
      expect(r.reviewReasons).toEqual(['UNSUPPORTED_RECEIPT_TYPE']);
    }
    const none = parseEkasaResponse(response({ type: undefined }))!;
    expect(none.receiptType).toBe('PD');
    expect(none.reviewReasons).toEqual([]);
  });

  it('lists an unknown item type once, however many lines have it', () => {
    const r = parseEkasaResponse(
      response({ totalPrice: 3 }, [
        { name: 'A', itemType: 'Q', quantity: 1, price: 1, vatRate: 20 },
        { name: 'B', itemType: 'R', quantity: 1, price: 2, vatRate: 20 },
      ]),
    )!;
    expect(r.reviewReasons).toEqual(['UNKNOWN_ITEM_TYPE']);
  });

  it('rejects a negative total (a refund receipt is not an import)', () => {
    expect(() => parseEkasaResponse(response({ totalPrice: -2.5 }))).toThrow(EkasaParseError);
  });

  it('treats any non-zero returnValue as "eKasa does not have it" (unknown or too old)', () => {
    for (const returnValue of [1, 2, 404, -1]) {
      expect(parseEkasaResponse({ returnValue })).toBeNull();
      expect(parseEkasaResponse({ returnValue, receipt: null })).toBeNull();
      expect(parseEkasaResponse({ returnValue, receipt: {} })).toBeNull();
      expect(parseEkasaResponse({ returnValue, receipt: response().receipt })).toBeNull();
    }
  });

  it('normalises the identifier to upper case without spaces', () => {
    const r = parseEkasaResponse(response({ receiptId: ` ${UID.toLowerCase().replace('o-', 'O-')} ` }))!;
    expect(r.uid).toBe(UID);
  });

  it('keeps a missing VAT rate as null', () => {
    const r = parseEkasaResponse(
      response({ totalPrice: 2 }, [{ name: 'A', itemType: 'K', quantity: 1, price: 2 }]),
    )!;
    expect(r.items[0].vatRate).toBeNull();
  });

  it('gives a zero quantity no unit price', () => {
    const r = parseEkasaResponse(
      response({ totalPrice: 2 }, [{ name: 'A', itemType: 'K', quantity: 0, price: 2, vatRate: 20 }]),
    )!;
    expect(r.items[0].unitPrice).toBeNull();
  });

  it('returns null when eKasa does not have the receipt', () => {
    expect(parseEkasaResponse({ returnValue: 1 })).toBeNull();
    expect(parseEkasaResponse({ returnValue: 0 })).toBeNull();
    expect(parseEkasaResponse({ returnValue: 0, receipt: null })).toBeNull();
  });

  it('throws a generic error for malformed data', () => {
    const bad = [
      null,
      'text',
      {},
      response({ items: [] }),
      response({ totalPrice: 'x' }),
      response({ totalPrice: 0 }),
      response({ issueDate: 'yesterday' }),
      response({ organization: { name: 'x' } }),
    ];
    for (const body of bad) expect(() => parseEkasaResponse(body)).toThrow(EkasaParseError);
  });

  it('does not echo response content in its error', () => {
    try {
      parseEkasaResponse(response({ issueDate: 'SECRET-VALUE' }));
    } catch (e) {
      expect((e as Error).message).toBe('JSON_PARSE_ERROR');
    }
  });
});
