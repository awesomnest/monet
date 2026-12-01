import { z } from 'zod';
import type { Setting } from '../generated/prisma/client.js';

export const PRICE_WARNING_SETTINGS_KEY = 'priceWarnings';
export const PRICE_WARNING_MAX_THRESHOLD = 1000;
export const PRICE_WARNING_MIN_HISTORY = 3;
export const PRICE_WARNING_MAX_HISTORY = 100;

const defaults = { thresholdPercent: 30, historySize: 10 };
const schema = z.object({
  thresholdPercent: z.number().int().min(1).max(PRICE_WARNING_MAX_THRESHOLD),
  historySize: z.number().int().min(PRICE_WARNING_MIN_HISTORY).max(PRICE_WARNING_MAX_HISTORY),
});

export type PriceWarningSettings = z.infer<typeof schema>;

export function priceWarningSettingsView(row: Setting | null) {
  const parsed = schema.safeParse(row?.value);
  return { ...(parsed.data ?? defaults), updatedAt: row?.updatedAt.toISOString() ?? null };
}
