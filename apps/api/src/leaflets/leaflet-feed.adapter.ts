import { z } from 'zod';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const POSITIVE_DECIMAL_RE = /^\d{1,12}(\.\d{1,3})?$/;

export const externalLeafletOfferSchema = z.object({
  merchantName: z.string().trim().min(1).max(200),
  merchantIco: z.string().trim().max(20).nullable().optional(),
  rawTitle: z.string().trim().min(1).max(200),
  promoPrice: z.union([z.string(), z.number()]).transform((v) => String(v).replace(',', '.').trim())
    .refine((v) => /^\d{1,12}(\.\d{1,2})?$/.test(v) && Number(v) > 0, 'promoPrice must be positive'),
  regularPrice: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).replace(',', '.').trim()))
    .refine((v) => v === null || (/^\d{1,12}(\.\d{1,2})?$/.test(v) && Number(v) > 0), 'regularPrice must be positive'),
  quantity: z
    .union([z.string(), z.number()])
    .optional()
    .transform((v) => (v === undefined ? '1' : String(v).replace(',', '.').trim()))
    .refine((v) => POSITIVE_DECIMAL_RE.test(v) && Number(v) > 0, 'quantity must be positive'),
  unit: z.enum(['KG', 'L', 'PIECE']).nullable().optional(),
  sizeAmount: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).replace(',', '.').trim()))
    .refine((v) => v === null || (POSITIVE_DECIMAL_RE.test(v) && Number(v) > 0), 'sizeAmount must be positive'),
  sizeUnit: z.enum(['KG', 'L', 'PIECE']).nullable().optional(),
  loyaltyProgram: z.string().trim().max(60).nullable().optional(),
  validFrom: z.string().regex(ISO_DATE_RE),
  validTo: z.string().regex(ISO_DATE_RE),
  externalKey: z.string().trim().min(1).max(200),
}).refine((o) => o.validTo >= o.validFrom, 'validTo must be on or after validFrom');

export const leafletFeedSchema = z.object({
  offers: z.array(externalLeafletOfferSchema).max(2000),
});

export type ExternalLeafletOffer = z.infer<typeof externalLeafletOfferSchema>;

export interface LeafletSourceAdapter {
  readonly name: string;
  fetchOffers(): Promise<ExternalLeafletOffer[]>;
}

const MAX_FEED_BYTES = 5 * 1024 * 1024;
const FEED_TIMEOUT_MS = 15_000;

export function parseLeafletFeedJson(payload: unknown): ExternalLeafletOffer[] {
  const parsed = leafletFeedSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`INVALID_LEAFLET_FEED: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`);
  }
  return parsed.data.offers;
}

export class JsonFeedLeafletAdapter implements LeafletSourceAdapter {
  readonly name = 'json-feed';

  constructor(
    private readonly feedUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async fetchOffers(): Promise<ExternalLeafletOffer[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
    try {
      const res = await this.fetchFn(this.feedUrl, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`LEAFLET_FEED_HTTP_${res.status}`);
      }
      const reader = res.body?.getReader();
      let text: string;
      if (reader) {
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_FEED_BYTES) {
            await reader.cancel();
            throw new Error('LEAFLET_FEED_TOO_LARGE');
          }
          chunks.push(value);
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        text = new TextDecoder().decode(merged);
      } else {
        text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_FEED_BYTES) {
          throw new Error('LEAFLET_FEED_TOO_LARGE');
        }
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error('INVALID_LEAFLET_FEED_JSON');
      }
      return parseLeafletFeedJson(json);
    } finally {
      clearTimeout(timer);
    }
  }
}
