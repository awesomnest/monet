import { z } from 'zod';
import type { AiConnection } from '../ai/ai-settings.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const extractedOfferSchema = z.object({
  rawTitle: z.string().trim().min(1).max(200),
  promoPrice: z
    .union([z.string(), z.number()])
    .transform((v) => String(v).replace(',', '.').trim())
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
    .refine((v) => /^\d{1,9}(\.\d{1,3})?$/.test(v) && Number(v) > 0, 'quantity must be positive'),
  unit: z.enum(['KG', 'L', 'PIECE']).nullable().optional(),
  sizeAmount: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).replace(',', '.').trim()))
    .refine((v) => v === null || (/^\d{1,9}(\.\d{1,3})?$/.test(v) && Number(v) > 0), 'sizeAmount must be positive'),
  sizeUnit: z.enum(['KG', 'L', 'PIECE']).nullable().optional(),
  loyaltyProgram: z.string().trim().max(60).nullable().optional(),
});

export const aiLeafletPreviewSchema = z.object({
  merchantName: z.string().trim().max(200).nullable().optional(),
  validFrom: z.string().regex(ISO_DATE_RE).nullable().optional(),
  validTo: z.string().regex(ISO_DATE_RE).nullable().optional(),
  offers: z.array(extractedOfferSchema).max(200),
});

export type AiLeafletPreview = z.infer<typeof aiLeafletPreviewSchema>;

const LEAFLET_VISION_PROMPT = [
  'Extract promotional grocery deals from this Slovak supermarket leaflet image.',
  'Return ONLY strict JSON matching:',
  '{"merchantName": string|null, "validFrom": "YYYY-MM-DD"|null, "validTo": "YYYY-MM-DD"|null,',
  '"offers": [{"rawTitle": string, "promoPrice": "1.99", "regularPrice": "2.99"|null,',
  '"quantity": "1", "unit": "KG"|"L"|"PIECE"|null, "sizeAmount": "0.250"|null, "sizeUnit": "KG"|"L"|"PIECE"|null,',
  '"loyaltyProgram": "Clubcard"|"Lidl Plus"|"Kaufland Card"|null}]}',
  'Convert grams to KG (e.g. 250g -> sizeAmount "0.250", sizeUnit "KG") and ml to L (500ml -> "0.500", "L").',
  'Only include offers with a clearly visible positive EUR price.',
].join(' ');

export function parseAiLeafletContent(content: string): AiLeafletPreview {
  const trimmed = content.trim();
  const unwrapped = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/, '')
    : trimmed;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(unwrapped);
  } catch {
    throw new Error('AI_LEAFLET_INVALID_JSON');
  }
  const validated = aiLeafletPreviewSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new Error(`AI_LEAFLET_SCHEMA_ERROR: ${validated.error.issues[0]?.message ?? 'invalid structure'}`);
  }
  return validated.data;
}

export async function extractLeafletOffersWithVisionAi(
  connection: AiConnection,
  imageBase64: string,
  mimeType: string,
  fetchFn: typeof fetch = fetch,
): Promise<AiLeafletPreview> {
  const models = connection.models.length > 0 ? connection.models : [connection.model];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    let lastError: Error = new Error('AI_PROVIDER_UNAVAILABLE');
    for (const model of models) {
      const response = await fetchFn(connection.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...connection.headers,
        },
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          temperature: 0,
          messages: [
            { role: 'system', content: LEAFLET_VISION_PROMPT },
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Extract the promotional offers from this leaflet page as JSON.' },
                { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } },
              ],
            },
          ],
        }),
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        throw new Error('AI_PROVIDER_REJECTED');
      }
      if (!response.ok) {
        lastError = new Error(`AI_PROVIDER_HTTP_${response.status}`);
        continue;
      }
      const data = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const text = data.choices?.[0]?.message?.content;
      if (!text) {
        lastError = new Error('AI_LEAFLET_EMPTY_RESPONSE');
        continue;
      }
      return parseAiLeafletContent(text);
    }
    throw lastError;
  } finally {
    clearTimeout(timer);
  }
}
