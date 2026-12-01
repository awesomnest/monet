import { Decimal } from 'decimal.js';
import { z } from 'zod';

/**
 * Parser for the eKasa receipt response (plan section 13, "eKasa Contract").
 * Pure: no network, no database. Money arrives as JSON numbers and is converted through
 * its text form, never through floating-point arithmetic.
 */

export class EkasaParseError extends Error {
  constructor() {
    // Generic on purpose: the response may hold personal data, so nothing from it is echoed.
    super('JSON_PARSE_ERROR');
  }
}

const text = z.string().transform((s) => s.trim());
const optionalText = z
  .string()
  .nullish()
  .transform((s) => (s ? s.trim() : null) || null);

const address = z.object({
  streetName: optionalText,
  propertyRegistrationNumber: optionalText,
  buildingNumber: optionalText,
  municipality: optionalText,
  postalCode: optionalText,
});

const itemSchema = z.object({
  name: text,
  itemType: z.string(),
  quantity: z.number().finite(),
  price: z.number().finite(),
  vatRate: z.number().finite().nullish(),
});

const envelopeSchema = z.object({
  returnValue: z.number(),
  receipt: z.unknown().optional(),
});

const receiptSchema = z.object({
  receiptId: z.string(),
  ico: z.string().optional(),
  issueDate: z.string(),
  totalPrice: z.number().finite(),
  type: z.string().nullish(),
  cashRegisterCode: z.string().nullish(),
  items: z.array(itemSchema).min(1),
  organization: z.object({ ico: z.string(), name: text }).extend(address.shape),
  unit: address.nullish(),
});

export type ItemKind = 'ITEM' | 'DISCOUNT';
export type ReviewReason = 'UNSUPPORTED_RECEIPT_TYPE' | 'UNKNOWN_ITEM_TYPE' | 'TOTAL_MISMATCH';

export interface ParsedItem {
  position: number;
  rawName: string;
  itemType: string;
  kind: ItemKind;
  quantity: Decimal;
  totalPrice: Decimal;
  /** Derived: total / quantity, 4 places. Null for a zero quantity. */
  unitPrice: Decimal | null;
  vatRate: Decimal | null;
}

export interface ParsedAddress {
  street: string | null;
  number: string | null;
  municipality: string | null;
  postalCode: string | null;
}

export interface ParsedReceipt {
  uid: string;
  ico: string;
  merchantName: string;
  location: ParsedAddress | null;
  cashRegisterCode: string | null;
  receiptType: string;
  issuedAt: Date;
  /** Local calendar date in Europe/Bratislava, `YYYY-MM-DD`. */
  occurredOn: string;
  total: Decimal;
  items: ParsedItem[];
  /** Why the receipt needs a person to look at it, besides total or mapping problems. */
  reviewReasons: ReviewReason[];
}

const TIME_ZONE = 'Europe/Bratislava';
const ISSUE_DATE_RE = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}):(\d{2})$/;

const zoneFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Offset of Europe/Bratislava from UTC at the given instant, in milliseconds. */
function zoneOffsetMs(instant: number): number {
  const parts: Record<string, string> = {};
  for (const p of zoneFormat.formatToParts(new Date(instant))) parts[p.type] = p.value;
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** Parses `dd.MM.yyyy HH:mm:ss` as local Europe/Bratislava time. Throws on anything else. */
export function parseIssueDate(value: string): { issuedAt: Date; occurredOn: string } {
  const m = ISSUE_DATE_RE.exec(value.trim());
  if (!m) throw new EkasaParseError();
  const [day, month, year, hour, minute, second] = m.slice(1).map(Number);
  const wallClock = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wallClock);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new EkasaParseError();
  }

  // Two passes handle the hours around a daylight-saving change.
  let instant = wallClock - zoneOffsetMs(wallClock);
  instant = wallClock - zoneOffsetMs(instant);
  const occurredOn = `${m[3]}-${m[2]}-${m[1]}`;
  return { issuedAt: new Date(instant), occurredOn };
}

const dec = (n: number): Decimal => new Decimal(String(n));

function toAddress(a: z.infer<typeof address> | null | undefined): ParsedAddress | null {
  if (!a) return null;
  const number = a.propertyRegistrationNumber ?? a.buildingNumber;
  const result: ParsedAddress = {
    street: a.streetName,
    number: a.propertyRegistrationNumber && a.buildingNumber
      ? `${a.propertyRegistrationNumber}/${a.buildingNumber}`
      : number,
    municipality: a.municipality,
    postalCode: a.postalCode,
  };
  return result.street || result.municipality ? result : null;
}

/** Parses a response body. `null` result means eKasa answered but does not have the receipt. */
export function parseEkasaResponse(body: unknown): ParsedReceipt | null {
  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) throw new EkasaParseError();
  if (envelope.data.returnValue !== 0 || envelope.data.receipt == null) return null;

  const parsedReceipt = receiptSchema.safeParse(envelope.data.receipt);
  if (!parsedReceipt.success) throw new EkasaParseError();
  const receipt = parsedReceipt.data;

  const { issuedAt, occurredOn } = parseIssueDate(receipt.issueDate);
  const total = dec(receipt.totalPrice);
  if (total.lte(0)) throw new EkasaParseError();

  const reviewReasons: ReviewReason[] = [];
  const receiptType = receipt.type ?? 'PD';
  if (receiptType !== 'PD') reviewReasons.push('UNSUPPORTED_RECEIPT_TYPE');

  const items: ParsedItem[] = receipt.items.map((item, index) => {
    let kind: ItemKind = 'ITEM';
    if (item.itemType === 'Z') kind = 'DISCOUNT';
    else if (item.itemType !== 'K' && !reviewReasons.includes('UNKNOWN_ITEM_TYPE')) {
      reviewReasons.push('UNKNOWN_ITEM_TYPE');
    }
    const quantity = dec(item.quantity);
    const totalPrice = dec(item.price);
    return {
      position: index + 1,
      rawName: item.name,
      itemType: item.itemType,
      kind,
      quantity,
      totalPrice,
      unitPrice: quantity.isZero()
        ? null
        : totalPrice.div(quantity).toDecimalPlaces(4, Decimal.ROUND_HALF_UP),
      vatRate: item.vatRate == null ? null : dec(item.vatRate),
    };
  });

  return {
    uid: receipt.receiptId.trim().toUpperCase(),
    ico: receipt.organization.ico.trim(),
    merchantName: receipt.organization.name,
    location: toAddress(receipt.unit),
    cashRegisterCode: receipt.cashRegisterCode ?? null,
    receiptType,
    issuedAt,
    occurredOn,
    total,
    items,
    reviewReasons,
  };
}

/** Sum of all item totals. The import flags the receipt when it differs from the receipt total. */
export function itemsTotal(items: ParsedItem[]): Decimal {
  return items.reduce((sum, i) => sum.plus(i.totalPrice), new Decimal(0));
}
