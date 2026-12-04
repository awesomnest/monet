import { validateEnv } from './env.js';

const base = {
  DATABASE_URL: 'postgresql://app:x@127.0.0.1:5432/monet',
  REDIS_URL: 'redis://:x@127.0.0.1:6379',
  JWT_SECRET: 'x'.repeat(32),
};

describe('validateEnv', () => {
  it('accepts a minimal valid environment and applies safe defaults', () => {
    const env = validateEnv(base);
    expect(env.COOKIE_SECURE).toBe(true);
    expect(env.API_HOST).toBe('127.0.0.1');
    expect(env.API_PORT).toBe(18481);
  });

  it('treats empty bootstrap credentials from Compose as unset', () => {
    const env = validateEnv({ ...base, ADMIN_EMAIL: '', ADMIN_PASSWORD: '' });
    expect(env.ADMIN_EMAIL).toBeUndefined();
    expect(env.ADMIN_PASSWORD).toBeUndefined();
    expect(() => validateEnv({ ...base, ADMIN_PASSWORD: 'short' })).toThrow(/ADMIN_PASSWORD/);
  });

  it('rejects a short JWT secret', () => {
    expect(() => validateEnv({ ...base, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });

  it('refuses insecure cookies in production without the explicit override', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', COOKIE_SECURE: 'false' })).toThrow(
      /ALLOW_INSECURE_HTTP/,
    );
    expect(
      validateEnv({ ...base, NODE_ENV: 'production', COOKIE_SECURE: 'false', ALLOW_INSECURE_HTTP: 'true' })
        .COOKIE_SECURE,
    ).toBe(false);
  });

  it('requires explicit container mode to bind to all interfaces', () => {
    expect(() => validateEnv({ ...base, API_HOST: '0.0.0.0' })).toThrow(/all interfaces/);
    const env = validateEnv({
      ...base,
      API_HOST: '0.0.0.0',
      API_CONTAINER_MODE: 'true',
      TRUSTED_PROXY_IPS: '172.29.81.2',
    });
    expect(env.API_HOST).toBe('0.0.0.0');
    expect(env.TRUSTED_PROXY_IPS).toEqual(['172.29.81.2']);
    expect(() => validateEnv({ ...base, TRUSTED_PROXY_IPS: '0.0.0.0/0' })).toThrow(/TRUSTED_PROXY_IPS/);
  });

  it('never prints secret values in the error message', () => {
    const secret = 'super-secret-value-123';
    try {
      validateEnv({ ...base, JWT_SECRET: 'short', REDIS_URL: `http://${secret}` });
    } catch (e) {
      expect(String(e)).not.toContain(secret);
    }
  });

  it('validates optional VAPID key pairing and subject prefix', () => {
    const empty = validateEnv({
      ...base,
      VAPID_PUBLIC_KEY: '',
      VAPID_PRIVATE_KEY: '',
      VAPID_SUBJECT: '',
    });
    expect(empty.VAPID_PUBLIC_KEY).toBeUndefined();
    expect(empty.VAPID_PRIVATE_KEY).toBeUndefined();
    expect(empty.VAPID_SUBJECT).toBeUndefined();

    const validKey = 'A'.repeat(43);
    expect(() => validateEnv({ ...base, VAPID_PUBLIC_KEY: validKey })).toThrow(/VAPID_PRIVATE_KEY/);
    expect(() => validateEnv({ ...base, VAPID_PRIVATE_KEY: validKey })).toThrow(/VAPID_PRIVATE_KEY/);
    expect(() => validateEnv({ ...base, VAPID_SUBJECT: 'http://insecure.local' })).toThrow(/VAPID_SUBJECT/);

    const valid = validateEnv({
      ...base,
      VAPID_PUBLIC_KEY: validKey,
      VAPID_PRIVATE_KEY: validKey,
      VAPID_SUBJECT: 'mailto:ops@monet.example',
    });
    expect(valid.VAPID_PUBLIC_KEY).toBe(validKey);
    expect(valid.VAPID_SUBJECT).toBe('mailto:ops@monet.example');
  });

  it('treats empty BACKUP_PASSPHRASE as unset and validates length without leaking the value', () => {
    expect(validateEnv({ ...base, BACKUP_PASSPHRASE: '' }).BACKUP_PASSPHRASE).toBeUndefined();

    const shortSecret = 'short-pass';
    try {
      validateEnv({ ...base, BACKUP_PASSPHRASE: shortSecret });
      expect.unreachable('Expected BACKUP_PASSPHRASE validation to fail');
    } catch (error) {
      expect(String(error)).toContain('BACKUP_PASSPHRASE');
      expect(String(error)).not.toContain(shortSecret);
    }

    const validPassphrase = 'p'.repeat(32);
    expect(validateEnv({ ...base, BACKUP_PASSPHRASE: validPassphrase }).BACKUP_PASSPHRASE).toBe(validPassphrase);
  });
});

