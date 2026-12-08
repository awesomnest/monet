import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { AppConfig } from '../config/app-config.js';
import type { Prisma, Setting } from '../generated/prisma/client.js';

export const AI_PROVIDERS = ['OFF', 'OPENAI', 'AZURE_OPENAI', 'GEMINI', 'GROQ', 'LOCAL'] as const;
export const AI_SETTINGS_KEY = 'aiProvider';
export const AI_MODEL_MAX_LENGTH = 500;
export const AI_MAX_MODELS = 10;
export const AI_BATCH_SIZE_MIN = 1;
export const AI_BATCH_SIZE_MAX = 100;
export const AI_BATCH_SIZE_DEFAULT = 100;
export const AI_RETRY_INTERVAL_MIN_MINUTES = 5;
export const AI_RETRY_INTERVAL_MAX_MINUTES = 1440;
export const AI_RETRY_INTERVAL_DEFAULT_MINUTES = 60;
export const AI_REASONING_MODES = ['BALANCED', 'FAST'] as const;
export type AiReasoningMode = (typeof AI_REASONING_MODES)[number];
export const AI_REASONING_MODE_DEFAULT: AiReasoningMode = 'BALANCED';
export const AI_CATALOGUE_LANGUAGES = ['SK', 'EN', 'AUTO'] as const;
export type AiCatalogueLanguage = (typeof AI_CATALOGUE_LANGUAGES)[number];
export const AI_CATALOGUE_LANGUAGE_DEFAULT: AiCatalogueLanguage = 'SK';

const providerSchema = z.enum(AI_PROVIDERS);
export type AiProvider = z.infer<typeof providerSchema>;
const reasoningModeSchema = z.enum(AI_REASONING_MODES);
const catalogueLanguageSchema = z.enum(AI_CATALOGUE_LANGUAGES);

export function isValidAiRetryInterval(value: number): boolean {
  return Number.isInteger(value)
    && (value === 0 || (value >= AI_RETRY_INTERVAL_MIN_MINUTES && value <= AI_RETRY_INTERVAL_MAX_MINUTES));
}

export function parseAiModels(value: string | null | undefined): string[] {
  if (!value) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const rawPart of value.split(',')) {
    const model = rawPart.trim();
    if (!model) continue;
    if (/[\u0000-\u001F\u007F]/.test(model)) return [];
    if (seen.has(model)) continue;
    seen.add(model);
    models.push(model);
  }
  return models;
}

export function normalizeAiModels(value: string | null | undefined): string | undefined {
  const models = parseAiModels(value);
  if (models.length === 0 || models.length > AI_MAX_MODELS) return undefined;
  const joined = models.join(', ');
  return joined.length <= AI_MODEL_MAX_LENGTH ? joined : undefined;
}

const settingsSchema = z.strictObject({
  aiProvider: providerSchema,
  aiModel: z.string().trim().min(1).max(AI_MODEL_MAX_LENGTH).optional(),
  aiEndpoint: z.string().max(2048).optional(),
  aiBatchSize: z.number().int().min(AI_BATCH_SIZE_MIN).max(AI_BATCH_SIZE_MAX).optional(),
  aiRetryIntervalMinutes: z.number().int().refine(isValidAiRetryInterval).optional(),
  aiReasoningMode: reasoningModeSchema.optional(),
  aiCatalogueLanguage: catalogueLanguageSchema.optional(),
  encryptedAiApiKey: z.string().optional(),
});
export type AiSettings = z.infer<typeof settingsSchema>;

const apiKeyEnvironment = {
  OPENAI: 'OPENAI_API_KEY',
  AZURE_OPENAI: 'AZURE_OPENAI_API_KEY',
  GEMINI: 'GEMINI_API_KEY',
  GROQ: 'GROQ_API_KEY',
  LOCAL: 'LOCAL_AI_API_KEY',
} as const;

export function aiEndpoint(provider: AiProvider, value: string): string | undefined {
  const url = URL.parse(value);
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return;
  const path = url.pathname.replace(/\/+$/, '');
  if (provider === 'LOCAL') return url.origin + path;
  if (provider === 'AZURE_OPENAI'
    && /\.(openai\.azure\.com|services\.ai\.azure\.com)$/.test(url.hostname)
    && !url.port && (path === '' || path === '/openai/v1')) return url.origin;
}

export function aiBatchSize(settings: Pick<AiSettings, 'aiBatchSize'>): number {
  return settings.aiBatchSize ?? AI_BATCH_SIZE_DEFAULT;
}

export function aiRetryIntervalMinutes(settings: Pick<AiSettings, 'aiRetryIntervalMinutes'>): number {
  return settings.aiRetryIntervalMinutes ?? AI_RETRY_INTERVAL_DEFAULT_MINUTES;
}

export function aiReasoningMode(settings: Pick<AiSettings, 'aiReasoningMode'>): AiReasoningMode {
  return settings.aiReasoningMode ?? AI_REASONING_MODE_DEFAULT;
}

export function aiCatalogueLanguage(settings: Pick<AiSettings, 'aiCatalogueLanguage'>): AiCatalogueLanguage {
  return settings.aiCatalogueLanguage ?? AI_CATALOGUE_LANGUAGE_DEFAULT;
}

export function readAiSettings(row: Setting | null): AiSettings & { updatedAt: string | null } {
  const stored = settingsSchema.safeParse(row?.value).data;
  const aiProvider = stored?.aiProvider ?? providerSchema.safeParse(row?.value).data ?? 'OFF';
  const model = stored?.aiModel ? normalizeAiModels(stored.aiModel) : undefined;
  const endpoint = stored?.aiEndpoint && aiEndpoint(aiProvider, stored.aiEndpoint);
  return {
    aiProvider,
    ...(aiProvider !== 'OFF' && model ? { aiModel: model } : {}),
    ...(endpoint ? { aiEndpoint: endpoint } : {}),
    ...(aiProvider !== 'OFF' && stored?.aiBatchSize !== undefined ? { aiBatchSize: stored.aiBatchSize } : {}),
    ...(aiProvider !== 'OFF' && stored?.aiRetryIntervalMinutes !== undefined
      ? { aiRetryIntervalMinutes: stored.aiRetryIntervalMinutes }
      : {}),
    ...(aiProvider !== 'OFF' && stored?.aiReasoningMode !== undefined
      ? { aiReasoningMode: stored.aiReasoningMode }
      : {}),
    ...(aiProvider !== 'OFF' && stored?.aiCatalogueLanguage !== undefined
      ? { aiCatalogueLanguage: stored.aiCatalogueLanguage }
      : {}),
    ...(aiProvider !== 'OFF' && stored?.encryptedAiApiKey ? { encryptedAiApiKey: stored.encryptedAiApiKey } : {}),
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

export async function aiSuggestionsEnabled(db: Pick<Prisma.TransactionClient, 'setting'>): Promise<boolean> {
  const setting = await db.setting.findUnique({ where: { key: AI_SETTINGS_KEY } });
  return readAiSettings(setting).aiProvider !== 'OFF';
}

export interface AiConnection {
  url: string;
  model: string;
  models: string[];
  provider: Exclude<AiProvider, 'OFF'>;
  reasoningMode?: AiReasoningMode;
  headers: Record<string, string>;
}

type AiKeyScope = Pick<AiSettings, 'aiProvider' | 'aiEndpoint'>;

function credentialEncryptionKey(config: AppConfig) {
  return Buffer.from(hkdfSync('sha256', config.get('JWT_SECRET'), '', 'monet/ai-provider-key/v1', 32));
}

function credentialScope(settings: AiKeyScope) {
  return Buffer.from(JSON.stringify([settings.aiProvider, settings.aiEndpoint ?? null]));
}

export function encryptAiApiKey(key: string, settings: AiKeyScope, config: AppConfig): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', credentialEncryptionKey(config), nonce);
  cipher.setAAD(credentialScope(settings));
  const ciphertext = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

type AiCredential = { source: 'saved' | 'environment'; key: string } | { source?: 'unreadable'; key?: undefined };

export function aiCredential(settings: AiSettings, config: AppConfig): AiCredential {
  if (settings.aiProvider === 'OFF') return {};
  if (settings.encryptedAiApiKey) {
    try {
      const encrypted = Buffer.from(settings.encryptedAiApiKey, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', credentialEncryptionKey(config), encrypted.subarray(0, 12));
      decipher.setAAD(credentialScope(settings));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      const key = Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString('utf8');
      return { source: 'saved', key };
    } catch {
      return { source: 'unreadable' };
    }
  }
  const key = config.get(apiKeyEnvironment[settings.aiProvider]);
  return key ? { source: 'environment', key } : {};
}

export function aiConnection(settings: AiSettings, { source, key }: AiCredential): AiConnection | null {
  const { aiEndpoint: endpoint, aiProvider: provider } = settings;
  const models = parseAiModels(settings.aiModel);
  if (!models.length || models.length > AI_MAX_MODELS || provider === 'OFF' || source === 'unreadable') return null;
  const model = models[0]!;
  const reasoningMode = aiReasoningMode(settings);
  if (provider === 'OPENAI') {
    return key ? { url: 'https://api.openai.com/v1/chat/completions', model, models, provider, reasoningMode, headers: { Authorization: `Bearer ${key}` } } : null;
  }
  if (provider === 'GEMINI') {
    return key
      ? { url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model, models, provider, reasoningMode, headers: { Authorization: `Bearer ${key}` } }
      : null;
  }
  if (provider === 'GROQ') {
    return key
      ? { url: 'https://api.groq.com/openai/v1/chat/completions', model, models, provider, reasoningMode, headers: { Authorization: `Bearer ${key}` } }
      : null;
  }
  if (!endpoint) return null;
  if (provider === 'AZURE_OPENAI') {
    return key ? { url: `${endpoint}/openai/v1/chat/completions`, model, models, provider, reasoningMode, headers: { 'api-key': key } } : null;
  }
  return { url: `${endpoint}/chat/completions`, model, models, provider, reasoningMode, headers: key ? { Authorization: `Bearer ${key}` } : {} };
}
