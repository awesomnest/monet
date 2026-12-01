import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/app-config.js';
import type { PrismaService } from '../prisma/prisma.module.js';
import {
  decryptVapidPrivateKey,
  encryptVapidPrivateKey,
  VapidKeysService,
} from './vapid-keys.service.js';

describe('encryptVapidPrivateKey / decryptVapidPrivateKey', () => {
  const secret = 's'.repeat(40);

  it('round-trips a VAPID private key with AES-256-GCM', () => {
    const encrypted = encryptVapidPrivateKey('priv-key-sample-12345', secret);
    expect(encrypted).not.toContain('priv-key-sample-12345');
    expect(decryptVapidPrivateKey(encrypted, secret)).toBe('priv-key-sample-12345');
  });

  it('returns null for wrong secret, tampered bytes, or short payloads', () => {
    const encrypted = encryptVapidPrivateKey('priv-key-sample-12345', secret);
    expect(decryptVapidPrivateKey(encrypted, 'different-secret-'.repeat(3))).toBeNull();
    const tampered = `${encrypted.slice(0, -2)}${encrypted.endsWith('AA') ? 'BB' : 'AA'}`;
    expect(decryptVapidPrivateKey(tampered, secret)).toBeNull();
    expect(decryptVapidPrivateKey('too-short', secret)).toBeNull();
  });
});

describe('VapidKeysService', () => {
  const makeConfig = (overrides: Record<string, string | undefined> = {}): AppConfig =>
    ({
      get: (key: string) =>
        ({
          JWT_SECRET: 'j'.repeat(40),
          WEB_ORIGIN: 'https://monet.example.test',
          VAPID_PUBLIC_KEY: undefined,
          VAPID_PRIVATE_KEY: undefined,
          VAPID_SUBJECT: undefined,
          ...overrides,
        })[key],
    }) as unknown as AppConfig;

  it('prefers explicit environment VAPID keys over database storage', async () => {
    const findUnique = vi.fn<() => Promise<unknown>>();
    const prisma = { setting: { findUnique } } as unknown as PrismaService;
    const service = new VapidKeysService(
      makeConfig({
        VAPID_PUBLIC_KEY: 'env-pub',
        VAPID_PRIVATE_KEY: 'env-priv',
        VAPID_SUBJECT: 'mailto:ops@example.test',
      }),
      prisma,
    );

    const keys = await service.getKeys();
    expect(keys).toEqual({
      publicKey: 'env-pub',
      privateKey: 'env-priv',
      subject: 'mailto:ops@example.test',
    });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('lazily generates, encrypts, persists, and caches VAPID keys with inflight dedupe', async () => {
    const findUnique = vi.fn<() => Promise<null>>().mockResolvedValue(null);
    const upsert = vi.fn<(args: { create: { value: { publicKey: string; encryptedPrivateKey: string } } }) => Promise<unknown>>()
      .mockResolvedValue({});
    const prisma = { setting: { findUnique, upsert } } as unknown as PrismaService;
    const service = new VapidKeysService(makeConfig({ WEB_ORIGIN: 'http://localhost:5173' }), prisma);

    const [first, second] = await Promise.all([service.getKeys(), service.getKeys()]);
    const third = await service.getKeys();

    expect(first).toBe(second);
    expect(third).toBe(first);
    expect(first.subject).toBe('mailto:admin@monet.local');
    expect(first.publicKey.length).toBeGreaterThan(20);
    expect(first.privateKey.length).toBeGreaterThan(20);
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledTimes(1);
    const stored = upsert.mock.calls[0]?.[0].create.value;
    expect(stored?.publicKey).toBe(first.publicKey);
    expect(decryptVapidPrivateKey(stored?.encryptedPrivateKey ?? '', 'j'.repeat(40))).toBe(first.privateKey);
  });

  it('reuses valid encrypted keys already stored in settings', async () => {
    const encryptedPrivateKey = encryptVapidPrivateKey('stored-priv', 'j'.repeat(40));
    const findUnique = vi.fn<() => Promise<unknown>>().mockResolvedValue({
      key: 'web_push.vapid',
      value: { publicKey: 'stored-pub', encryptedPrivateKey },
    });
    const upsert = vi.fn<() => Promise<unknown>>();
    const prisma = { setting: { findUnique, upsert } } as unknown as PrismaService;
    const service = new VapidKeysService(makeConfig(), prisma);

    const keys = await service.getKeys();
    expect(keys).toEqual({
      publicKey: 'stored-pub',
      privateKey: 'stored-priv',
      subject: 'https://monet.example.test',
    });
    expect(upsert).not.toHaveBeenCalled();
  });
});
