import { describe, expect, it } from 'vitest';
import { extractReceiptUid, QrError } from './qr.js';

const UID = 'O-0123456789ABCDEF0123456789ABCDEF';

describe('extractReceiptUid', () => {
  it('accepts a receipt identifier', () => {
    expect(extractReceiptUid(UID)).toBe(UID);
  });

  it('trims, upper-cases and accepts the printed UID: label', () => {
    expect(extractReceiptUid(`  UID:${UID.toLowerCase().replace('o-', 'O-')}\n`)).toBe(UID);
    expect(extractReceiptUid(`uid: ${UID}`)).toBe(UID);
  });

  it('rejects other QR codes as NOT_A_RECEIPT_QR', () => {
    const other = 'AAAAAAAA-BBBBBBBB-CCCCCCCC-DDDDDDDD-EEEEEEEE:1:2:3.5';
    expect(() => extractReceiptUid(other)).toThrow(QrError);
    try {
      extractReceiptUid(other);
    } catch (e) {
      expect((e as QrError).reason).toBe('NOT_A_RECEIPT_QR');
    }
  });

  it('rejects wrong length and non-hex characters', () => {
    expect(() => extractReceiptUid('O-0123')).toThrow(QrError);
    expect(() => extractReceiptUid(`O-${'G'.repeat(32)}`)).toThrow(QrError);
    expect(() => extractReceiptUid(`${UID}0`)).toThrow(QrError);
  });

  it('rejects empty, oversized and non-string input as QR_INVALID', () => {
    for (const bad of ['', '   ', 'x'.repeat(201), null, undefined, 42, {}]) {
      try {
        extractReceiptUid(bad);
        throw new Error('should not pass');
      } catch (e) {
        expect(e).toBeInstanceOf(QrError);
        expect((e as QrError).reason).toBe('QR_INVALID');
      }
    }
  });
});
