import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/app-config.js';
import type { RedisService } from '../redis/redis.module.js';
import { EkasaClient, ekasaDayKey } from './ekasa.client.js';

/** A tiny in-memory Redis with only the commands the client uses. */
function fakeRedis(onWait: () => void) {
  const counters = new Map<string, number>();
  let slotBusy = true;
  const client = {
    exists: async () => 0,
    set: async () => {
      if (slotBusy) return null;
      return 'OK';
    },
    pttl: async () => {
      // The first wait for the shared slot is when the clock passes midnight; the slot is free afterwards.
      onWait();
      slotBusy = false;
      return 25;
    },
    get: async (key: string) => counters.get(key) ?? null,
    eval: async (_script: string, _keyCount: number, key: string, limit: number) => {
      const used = counters.get(key) ?? 0;
      if (used >= limit) return 0;
      counters.set(key, used + 1);
      return 1;
    },
    expire: async () => 1,
    del: async () => 1,
  };
  return { redis: { client } as unknown as RedisService, counters };
}

const config = (cap: number) =>
  ({
    get: (key: string) =>
      ({
        EKASA_DAILY_CAP: cap,
        EKASA_MIN_INTERVAL_MS: 25,
        EKASA_TIMEOUT_MS: 1000,
        EKASA_URL: 'https://ekasa.invalid/receipt',
        EKASA_ORIGIN: 'https://ekasa.invalid',
        EKASA_REFERER: 'https://ekasa.invalid/',
        EKASA_USER_AGENT: 'test',
      })[key],
  }) as unknown as AppConfig;

describe('EkasaClient daily cap (#86)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  it('charges a lookup that waited past Bratislava midnight to the new day', async () => {
    // 23:59:59.990 in Bratislava (UTC+1 in winter) is 22:59:59.990 UTC.
    vi.setSystemTime(new Date('2026-12-01T22:59:59.990Z'));
    const before = ekasaDayKey();
    const after = ekasaDayKey(new Date('2026-12-01T23:00:00.010Z'));
    expect(after).not.toBe(before);

    const { redis, counters } = fakeRedis(() => vi.setSystemTime(new Date('2026-12-01T23:00:00.010Z')));
    const client = new EkasaClient(config(1), redis);
    client.fetchFn = (async () => new Response('{}', { status: 200 })) as typeof fetch;

    await client.fetchReceipt('O-0123456789ABCDEF0123456789ABCDEF');

    expect(counters.get(before)).toBeUndefined();
    expect(counters.get(after)).toBe(1);
  });

  it('with a cap of 1, the second lookup of the day is blocked without calling eKasa', async () => {
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    const { redis } = fakeRedis(() => undefined);
    const client = new EkasaClient(config(1), redis);
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    client.fetchFn = fetchFn as unknown as typeof fetch;

    await client.fetchReceipt('O-0123456789ABCDEF0123456789ABCDEF');
    await expect(client.fetchReceipt('O-0123456789ABCDEF0123456789ABCDEF')).rejects.toMatchObject({ reason: 'FS_BLOCKED' });
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // The next calendar day has a fresh allowance.
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    await client.fetchReceipt('O-0123456789ABCDEF0123456789ABCDEF');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('resumes a capped batch at Bratislava midnight after a daylight-saving change', async () => {
    vi.setSystemTime(new Date('2026-03-29T10:00:00Z'));
    const { redis, counters } = fakeRedis(() => undefined);
    counters.set(ekasaDayKey(), 1);
    const client = new EkasaClient(config(1), redis);
    const fetchFn = vi.fn(async () => new Response('{}'));
    client.fetchFn = fetchFn;

    await expect(client.fetchReceipt('O-0123456789ABCDEF0123456789ABCDEF', undefined, true)).rejects.toMatchObject({
      reason: 'DAILY_LIMIT',
      resumeAt: new Date('2026-03-29T22:00:00Z'),
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(counters.get(ekasaDayKey())).toBe(1);
  });

  it('treats HTTP 410 Gone as FS_NOT_FOUND', async () => {
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    const { redis } = fakeRedis(() => undefined);
    const client = new EkasaClient(config(5), redis);
    client.fetchFn = (async () => new Response('', { status: 410 })) as typeof fetch;

    await expect(client.fetchReceipt('O-0123456789ABCDEF0123456789ABCDEF')).rejects.toMatchObject({
      reason: 'FS_NOT_FOUND',
    });
  });

  it('cancels oversized streamed responses before buffering the entire body', async () => {
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    const { redis } = fakeRedis(() => undefined);
    const client = new EkasaClient(config(5), redis);
    let chunksPulled = 0;
    let canceled = false;
    const chunk = new Uint8Array(1_000_000).fill(97); // 1 MB of 'a'
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled++;
        controller.enqueue(chunk);
      },
      cancel() {
        canceled = true;
      },
    });
    client.fetchFn = (async () => new Response(stream, { status: 200 })) as typeof fetch;

    await expect(client.fetchReceipt('O-0123456789ABCDEF0123456789ABCDEF')).rejects.toMatchObject({
      reason: 'JSON_PARSE_ERROR',
    });
    expect(canceled).toBe(true);
    expect(chunksPulled).toBeLessThanOrEqual(7);
  });
});
