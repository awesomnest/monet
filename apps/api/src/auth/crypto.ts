import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';

// OWASP minimum for Argon2id: m=19 MiB, t=2, p=1. Stronger than the minimum.
const ARGON_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 32 * 1024, // 32 MiB
  timeCost: 3,
  parallelism: 1,
} as const;

export const hashPassword = (password: string): Promise<string> =>
  argon2.hash(password, ARGON_OPTIONS);

export const verifyPassword = async (hash: string, password: string): Promise<boolean> => {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
};

/** True when the stored hash was made with weaker parameters than the current ones. */
export const needsRehash = (hash: string): boolean => argon2.needsRehash(hash, ARGON_OPTIONS);

/** A valid hash of a random value, used to equalise timing when the email is unknown. */
export const DUMMY_HASH = await argon2.hash(randomBytes(16).toString('hex'), ARGON_OPTIONS);

/** Opaque refresh token: 256 random bits, URL-safe. Only its SHA-256 is stored. */
export const newRefreshToken = (): string => randomBytes(32).toString('base64url');

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export const safeEqual = (a: string, b: string): boolean => {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};
