import { Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.module.js';

const WINDOW_SECONDS = 15 * 60;
const MAX_FAILURES = 5;

/**
 * Login lockout (plan section 21): 5 failed logins per account and per IP address within
 * 15 minutes lock that account or IP for the rest of the window. Counters live in Redis with
 * a TTL, so they expire on their own and never touch the users table.
 */
@Injectable()
export class LoginLimiter {
  constructor(private readonly redis: RedisService) {}

  private keys(email: string, ip: string): string[] {
    return [`login:fail:acct:${email.toLowerCase()}`, `login:fail:ip:${ip}`];
  }

  /** Seconds the caller must wait, or 0 when login is allowed. */
  async retryAfter(email: string, ip: string): Promise<number> {
    let longest = 0;
    for (const key of this.keys(email, ip)) {
      const count = Number(await this.redis.client.get(key));
      if (count >= MAX_FAILURES) {
        longest = Math.max(longest, Math.max(await this.redis.client.ttl(key), 1));
      }
    }
    return longest;
  }

  async recordFailure(email: string, ip: string): Promise<void> {
    for (const key of this.keys(email, ip)) {
      const count = await this.redis.client.incr(key);
      if (count === 1) await this.redis.client.expire(key, WINDOW_SECONDS);
    }
  }

  async reset(email: string): Promise<void> {
    await this.redis.client.del(this.keys(email, '')[0]!);
  }
}
