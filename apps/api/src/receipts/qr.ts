/**
 * QR payload rules (plan section 13, spike S2). A receipt QR code holds only the eKasa receipt
 * identifier: `O-` followed by 32 hexadecimal characters. Anything else is never sent to eKasa.
 */

const RECEIPT_ID_RE = /^O-[0-9A-F]{32}$/;

export type QrFailure = 'QR_INVALID' | 'NOT_A_RECEIPT_QR';

export class QrError extends Error {
  constructor(public readonly reason: QrFailure) {
    super(reason);
  }
}

/**
 * Returns the receipt identifier (the `uid`) for a scanned payload.
 * Surrounding whitespace and a leading `UID:` label (printed on the receipt) are tolerated,
 * and hex digits are upper-cased, because the identifier is case-insensitive when typed by hand.
 */
export function extractReceiptUid(payload: unknown): string {
  if (typeof payload !== 'string') throw new QrError('QR_INVALID');
  const text = payload.trim();
  if (text.length === 0 || text.length > 200) throw new QrError('QR_INVALID');

  const candidate = text.replace(/^UID:\s*/i, '').toUpperCase();
  if (!RECEIPT_ID_RE.test(candidate)) throw new QrError('NOT_A_RECEIPT_QR');
  return candidate;
}
