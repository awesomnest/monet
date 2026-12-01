import { Injectable, Logger } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppConfig } from '../config/app-config.js';
import type { FailureReason, ReceiptBatchPauseReason } from '../generated/prisma/enums.js';
import { RedisService } from '../redis/redis.module.js';
import { parseIssueDate } from './ekasa-parser.js';

/** A lookup failure, already mapped to the receipt failure reasons (plan section 12). */
export class EkasaError extends Error {
  constructor(public readonly reason: FailureReason) {
    super(reason);
  }
}

export class EkasaBatchPaused extends Error {
  constructor(
    public readonly reason: ReceiptBatchPauseReason,
    public readonly resumeAt: Date,
  ) {
    super(reason);
  }
}

const SLOT_KEY = 'ekasa:slot';
const REJECTIONS_KEY = 'ekasa:rejections';
const PAUSED_KEY = 'ekasa:paused';
const REJECTION_WINDOW_S = 600;
const PAUSE_S = 3600;
const BREAKER_THRESHOLD = 3;
const MAX_WAIT_MS = 30_000;
const MAX_BODY_CHARS = 5_000_000;
/** Firewall and rate-limit answers. Three in a row open the circuit breaker. */
const REJECTED = new Set([403, 429, 499]);

const LOCAL_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bratislava' });
/** The Redis key of today's lookup counter, by calendar day in the household's time zone. */
export const ekasaDayKey = (now: Date = new Date()): string => `ekasa:day:${LOCAL_DAY.format(now)}`;
const DAY_KEY_TTL_S = 2 * 24 * 3600;
const TAKE_LOOKUP = `
  local used = tonumber(redis.call('GET', KEYS[1]) or '0')
  if used >= tonumber(ARGV[1]) then return 0 end
  if redis.call('INCR', KEYS[1]) == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[2])
  end
  return 1
`;

function nextLocalMidnight(now: Date): Date {
  const tomorrow = new Date(Date.parse(`${LOCAL_DAY.format(now)}T00:00:00Z`) + 86_400_000);
  const [year, month, day] = tomorrow.toISOString().slice(0, 10).split('-');
  return parseIssueDate(`${day}.${month}.${year} 00:00:00`).issuedAt;
}

/**
 * Client for the public eKasa verification page (plan section 13, "eKasa Client Rules").
 * This is an undocumented interface, so it is used gently: one request per interval
 * (shared through Redis), a circuit breaker after repeated rejections, TLS always verified.
 * Neither the receipt identifier nor the response is ever logged.
 */
@Injectable()
export class EkasaClient {
  private readonly logger = new Logger('Ekasa');
  /** Replaceable in tests. */
  fetchFn: typeof fetch = (input, init) => fetch(input, init);

  constructor(
    private readonly config: AppConfig,
    private readonly redis: RedisService,
  ) {}

  /** Returns the parsed JSON body. Throws EkasaError with a failure reason. */
  async fetchReceipt(uid: string, signal?: AbortSignal, batch = false): Promise<unknown> {
    const redis = this.redis.client;

    try {
      await this.checkBreaker(batch);
      const dailyCap = this.config.get('EKASA_DAILY_CAP');
      const start = new Date();
      if (batch && Number(await redis.get(ekasaDayKey(start))) >= dailyCap) {
        throw new EkasaBatchPaused('DAILY_LIMIT', nextLocalMidnight(start));
      }
      await this.waitForSlot(signal, batch);
      await this.checkBreaker(batch);
      signal?.throwIfAborted();
      // Charge the day on which the request leaves, even if it waited past midnight for a slot.
      const now = new Date();
      const allowed = await redis.eval(TAKE_LOOKUP, 1, ekasaDayKey(now), dailyCap, DAY_KEY_TTL_S);
      if (allowed !== 1) {
        if (batch) throw new EkasaBatchPaused('DAILY_LIMIT', nextLocalMidnight(now));
        throw new EkasaError('FS_BLOCKED');
      }
    } catch (e) {
      if (e instanceof EkasaError || e instanceof EkasaBatchPaused) throw e;
      throw new EkasaError(signal?.aborted ? 'FS_TIMEOUT' : 'FS_UNAVAILABLE');
    }

    const deadline = AbortSignal.timeout(this.config.get('EKASA_TIMEOUT_MS'));
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response: Response;
    try {
      response = await this.fetchFn(this.config.get('EKASA_URL'), {
        method: 'POST',
        redirect: 'error',
        signal: requestSignal,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'sk',
          'Cache-Control': 'no-cache',
          'Content-Type': 'application/json;charset=UTF-8',
          Origin: this.config.get('EKASA_ORIGIN'),
          Referer: this.config.get('EKASA_REFERER'),
          'User-Agent': this.config.get('EKASA_USER_AGENT'),
        },
        body: JSON.stringify({ receiptId: uid }),
      });
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      throw new EkasaError(name === 'TimeoutError' || name === 'AbortError' ? 'FS_TIMEOUT' : 'FS_UNAVAILABLE');
    }

    if (REJECTED.has(response.status)) {
      await this.recordRejection();
      this.logger.warn(`eKasa rejected the request (HTTP ${response.status})`);
      if (batch) throw new EkasaBatchPaused('FS_BLOCKED', new Date(Date.now() + PAUSE_S * 1_000));
      throw new EkasaError('FS_BLOCKED');
    }
    if (response.status === 404 || response.status === 410) throw new EkasaError('FS_NOT_FOUND');
    if (response.status >= 500) throw new EkasaError('FS_UNAVAILABLE');
    if (!response.ok) throw new EkasaError('UNKNOWN_ERROR');

    const text = await this.readTextBounded(response, requestSignal);

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new EkasaError('JSON_PARSE_ERROR');
    }
    await redis.del(REJECTIONS_KEY).catch(() => undefined);
    return body;
  }

  /** Reads a response body up to MAX_BODY_CHARS bytes, canceling early on overflow to protect container memory. */
  private async readTextBounded(response: Response, requestSignal: AbortSignal): Promise<string> {
    if (!response.body) {
      let text: string;
      try {
        text = await response.text();
      } catch {
        throw new EkasaError(requestSignal.aborted ? 'FS_TIMEOUT' : 'FS_UNAVAILABLE');
      }
      if (Buffer.byteLength(text, 'utf8') > MAX_BODY_CHARS) throw new EkasaError('JSON_PARSE_ERROR');
      return text;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    let text = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_BODY_CHARS) {
          await reader.cancel().catch(() => undefined);
          throw new EkasaError('JSON_PARSE_ERROR');
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      return text;
    } catch (e) {
      if (e instanceof EkasaError) throw e;
      throw new EkasaError(requestSignal.aborted ? 'FS_TIMEOUT' : 'FS_UNAVAILABLE');
    }
  }

  /** For the screens: whether lookups are paused and how much of today's allowance is used. No receipt data. */
  async status(): Promise<{ paused: boolean; usedToday: number; dailyCap: number }> {
    const dailyCap = this.config.get('EKASA_DAILY_CAP');
    try {
      const [paused, used] = await Promise.all([this.redis.client.exists(PAUSED_KEY), this.redis.client.get(ekasaDayKey())]);
      return { paused: paused > 0 || Number(used ?? 0) >= dailyCap, usedToday: Math.min(Number(used ?? 0), dailyCap), dailyCap };
    } catch {
      return { paused: false, usedToday: 0, dailyCap };
    }
  }

  private async checkBreaker(batch: boolean): Promise<void> {
    const redis = this.redis.client;
    if (!(await redis.exists(PAUSED_KEY))) return;
    if (batch) {
      const ttl = await redis.pttl(PAUSED_KEY);
      if (ttl !== -2) throw new EkasaBatchPaused('FS_BLOCKED', new Date(Date.now() + (ttl > 0 ? ttl : PAUSE_S * 1_000)));
      return;
    }
    throw new EkasaError('FS_BLOCKED');
  }

  /** Waits until this process may send the next request. At most one request per interval. */
  private async waitForSlot(signal: AbortSignal | undefined, batch: boolean): Promise<void> {
    const configured = this.config.get('EKASA_MIN_INTERVAL_MS');
    const interval = batch ? Math.max(1_000, configured) : configured;
    if (interval === 0) return;
    const deadline = Date.now() + MAX_WAIT_MS;
    for (;;) {
      signal?.throwIfAborted();
      const got = await this.redis.client.set(SLOT_KEY, '1', 'PX', interval, 'NX');
      if (got === 'OK') return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new EkasaError('FS_UNAVAILABLE');
      const ttl = await this.redis.client.pttl(SLOT_KEY);
      await sleep(Math.min(Math.max(ttl, 25), interval, remaining), undefined, { signal });
    }
  }

  private async recordRejection(): Promise<void> {
    try {
      const redis = this.redis.client;
      const count = await redis.incr(REJECTIONS_KEY);
      if (count === 1) await redis.expire(REJECTIONS_KEY, REJECTION_WINDOW_S);
      if (count >= BREAKER_THRESHOLD) {
        await redis.set(PAUSED_KEY, '1', 'EX', PAUSE_S);
        await redis.del(REJECTIONS_KEY);
        this.logger.warn('eKasa circuit breaker opened, lookups paused for one hour');
      }
    } catch {
      // The breaker is best effort. The request itself already failed with FS_BLOCKED.
    }
  }
}
