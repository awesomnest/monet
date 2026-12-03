import { isIP } from 'node:net';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true');

const optionalApiKey = z.string().trim().default('');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    TZ: z.string().default('Europe/Bratislava'),
    API_PORT: z.coerce.number().int().min(1024).max(65535).default(18481),
    API_HOST: z.string().default('127.0.0.1'),
    API_CONTAINER_MODE: bool.default(false),
    TRUSTED_PROXY_IPS: z
      .string()
      .default('')
      .transform((value) => value.trim() === '' ? [] : value.split(',').map((address) => address.trim()))
      .pipe(z.array(z.string().refine((address) => isIP(address) !== 0, 'Expected a proxy IP address'))),
    DATABASE_URL: z.string().startsWith('postgresql://'),
    // Optional PostgreSQL schema. Used by the integration tests (throwaway schema). Default: public.
    DATABASE_SCHEMA: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).optional(),
    REDIS_URL: z.string().startsWith('redis://'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    COOKIE_SECURE: bool.default(true),
    ALLOW_INSECURE_HTTP: bool.default(false),
    DALI_FOOD_SERVICE_ENABLED: bool.default(false),
    // Compose supplies empty strings after the bootstrap credentials are removed.
    ADMIN_EMAIL: z.preprocess((value) => value === '' ? undefined : value, z.string().email().optional()),
    ADMIN_PASSWORD: z.preprocess((value) => value === '' ? undefined : value, z.string().min(12).optional()),
    WEB_ORIGIN: z.string().url().default('http://127.0.0.1:18480'),
    CATALOGUE_SOURCE_URL: z.preprocess((value) => value === '' ? undefined : value,
      z.url({ protocol: /^https$/ }).refine((value) => {
        const url = new URL(value);
        return !url.username && !url.password && !url.hash;
      }).optional()),
    LEAFLET_FEED_URL: z.preprocess((value) => value === '' ? undefined : value,
      z.url({ protocol: /^https?$/ }).refine((value) => {
        const url = new URL(value);
        return !url.username && !url.password && !url.hash;
      }).optional()),
    CATALOGUE_GITHUB_REPO: z.preprocess((value) => value === '' ? undefined : value,
      z.string().regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/).optional()),
    CATALOGUE_GITHUB_BRANCH: z.string().regex(/^[A-Za-z0-9_.-]+$/).default('main'),
    CATALOGUE_GITHUB_PATH: z.string().max(200).regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.json$/)
      .refine((value) => !value.split('/').some((part) => part === '..' || part === '.')).default('catalogue.json'),
    CATALOGUE_GITHUB_TOKEN: optionalApiKey,
    OPENAI_API_KEY: optionalApiKey,
    AZURE_OPENAI_API_KEY: optionalApiKey,
    GEMINI_API_KEY: optionalApiKey,
    GROQ_API_KEY: optionalApiKey,
    LOCAL_AI_API_KEY: optionalApiKey,
    BACKUP_DIR: z.string().min(1).default('backups'),
    BACKUP_PASSPHRASE: z.preprocess(
      (value) => value === '' ? undefined : value,
      z
        .string()
        .min(16, 'BACKUP_PASSPHRASE must be at least 16 characters')
        .max(8192)
        .refine((value) => !value.includes('\0'), 'BACKUP_PASSPHRASE must not contain NUL bytes')
        .optional(),
    ),
    BACKUP_PASSPHRASE_FILE: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
    BACKUP_RCLONE_REMOTE: z.preprocess((value) => value === '' ? undefined : value,
      z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*:[^:\r\n]*$/, 'Expected an rclone remote name and optional folder').optional()),
    BACKUP_RCLONE_PASSWORD_FILE: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
    BACKUP_RESTORE_DATABASE_URL_FILE: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
    // eKasa lookup (plan section 13, "eKasa Client Rules"). The address and headers are
    // configuration because the public verification page can change them without notice.
    EKASA_URL: z
      .string()
      .url()
      .startsWith('https://')
      .default('https://ekasa.financnasprava.sk/mdu/api/v1/opd/receipt/find'),
    EKASA_ORIGIN: z.string().url().default('https://opd.financnasprava.sk'),
    EKASA_REFERER: z.string().url().default('https://opd.financnasprava.sk/'),
    EKASA_USER_AGENT: z.string().min(1).max(300).default('monet/0.3 (self-hosted)'),
    EKASA_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(60000).default(1000),
    EKASA_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
    // Lookups per day, all users together (plan section 13, decision 49). When reached, lookups wait until tomorrow.
    EKASA_DAILY_CAP: z.coerce.number().int().min(1).max(10000).default(200),
    // Optional Web Push VAPID configuration. When omitted, MONET lazily generates and encrypts keys in settings.
    VAPID_PUBLIC_KEY: z.preprocess((value) => value === '' ? undefined : value,
      z.string().regex(/^[A-Za-z0-9_-]{32,200}$/).optional()),
    VAPID_PRIVATE_KEY: z.preprocess((value) => value === '' ? undefined : value,
      z.string().regex(/^[A-Za-z0-9_-]{32,200}$/).optional()),
    VAPID_SUBJECT: z.preprocess((value) => value === '' ? undefined : value,
      z.string().refine((value) => value.startsWith('mailto:') || value.startsWith('https://'), {
        message: 'VAPID_SUBJECT must start with mailto: or https://',
      }).optional()),
  })
  .superRefine((env, ctx) => {
    if (Boolean(env.VAPID_PUBLIC_KEY) !== Boolean(env.VAPID_PRIVATE_KEY)) {
      ctx.addIssue({
        code: 'custom',
        path: ['VAPID_PRIVATE_KEY'],
        message: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must either both be set or both be omitted',
      });
    }
    if (env.NODE_ENV === 'production' && !env.COOKIE_SECURE && !env.ALLOW_INSECURE_HTTP) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message:
          'COOKIE_SECURE=false in production needs ALLOW_INSECURE_HTTP=true (temporary HTTP stage A only)',
      });
    }
    if (!env.API_CONTAINER_MODE && (env.API_HOST === '0.0.0.0' || env.API_HOST === '::')) {
      ctx.addIssue({
        code: 'custom',
        path: ['API_HOST'],
        message: 'API_HOST can bind to all interfaces only with API_CONTAINER_MODE=true',
      });
    }
  });

export type Env = z.infer<typeof schema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = schema.safeParse(raw);
  if (!result.success) {
    // Names and messages only. Values are never printed (they may be secrets).
    const problems = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${problems}`);
  }
  return result.data;
}
