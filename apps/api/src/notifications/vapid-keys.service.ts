import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { generateVAPIDKeys } from 'web-push';
import { AppConfig } from '../config/app-config.js';
import { PrismaService } from '../prisma/prisma.module.js';

const VAPID_SETTING_KEY = 'web_push.vapid';
const VAPID_AAD = Buffer.from('monet/web-push-vapid/v1');

export interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
  subject: string;
}

interface StoredVapidSetting {
  publicKey: string;
  encryptedPrivateKey: string;
}

function encryptionKey(jwtSecret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', jwtSecret, '', 'monet/web-push-vapid/v1', 32));
}

export function encryptVapidPrivateKey(privateKey: string, jwtSecret: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(jwtSecret), nonce);
  cipher.setAAD(VAPID_AAD);
  const ciphertext = Buffer.concat([cipher.update(privateKey, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

export function decryptVapidPrivateKey(encoded: string, jwtSecret: string): string | null {
  try {
    const raw = Buffer.from(encoded, 'base64url');
    if (raw.length <= 28) return null;
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(jwtSecret), raw.subarray(0, 12));
    decipher.setAAD(VAPID_AAD);
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function isStoredVapid(value: unknown): value is StoredVapidSetting {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as StoredVapidSetting).publicKey === 'string' &&
    typeof (value as StoredVapidSetting).encryptedPrivateKey === 'string'
  );
}

@Injectable()
export class VapidKeysService {
  private cached: VapidKeyPair | null = null;
  private inflight: Promise<VapidKeyPair> | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
  ) {}

  private defaultSubject(): string {
    const configured = this.config.get('VAPID_SUBJECT');
    if (configured) return configured;
    const origin = this.config.get('WEB_ORIGIN');
    if (origin.startsWith('https://')) return origin;
    return 'mailto:admin@monet.local';
  }

  /**
   * Returns configured env VAPID keys, or lazily loads/generates an AES-256-GCM-encrypted pair in `settings`.
   */
  async getKeys(): Promise<VapidKeyPair> {
    if (this.cached) return this.cached;
    if (this.inflight) return this.inflight;

    this.inflight = this.loadOrCreateKeys().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async loadOrCreateKeys(): Promise<VapidKeyPair> {
    const subject = this.defaultSubject();
    const envPublic = this.config.get('VAPID_PUBLIC_KEY');
    const envPrivate = this.config.get('VAPID_PRIVATE_KEY');
    if (envPublic && envPrivate) {
      this.cached = { publicKey: envPublic, privateKey: envPrivate, subject };
      return this.cached;
    }

    const jwtSecret = this.config.get('JWT_SECRET');
    const existing = await this.prisma.setting.findUnique({ where: { key: VAPID_SETTING_KEY } });
    if (existing && isStoredVapid(existing.value)) {
      const privateKey = decryptVapidPrivateKey(existing.value.encryptedPrivateKey, jwtSecret);
      if (privateKey) {
        this.cached = { publicKey: existing.value.publicKey, privateKey, subject };
        return this.cached;
      }
    }

    const generated = generateVAPIDKeys();
    const encryptedPrivateKey = encryptVapidPrivateKey(generated.privateKey, jwtSecret);
    await this.prisma.setting.upsert({
      where: { key: VAPID_SETTING_KEY },
      create: {
        key: VAPID_SETTING_KEY,
        value: { publicKey: generated.publicKey, encryptedPrivateKey },
      },
      update: {
        value: { publicKey: generated.publicKey, encryptedPrivateKey },
      },
    });
    this.cached = { publicKey: generated.publicKey, privateKey: generated.privateKey, subject };
    return this.cached;
  }
}
