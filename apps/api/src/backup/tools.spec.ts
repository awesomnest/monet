import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readSecret, readSecretWithFallback } from './tools.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'monet-tools-spec-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('readSecretWithFallback', () => {
  const fileSecret = 'file-passphrase-123456';
  const envSecret = 'env-passphrase-1234567';

  it('prefers the mounted secret file over the environment fallback when both are set', async () => {
    const dir = await makeTempDir();
    const path = join(dir, 'passphrase');
    await writeFile(path, `${fileSecret}\n`, { mode: 0o600 });

    await expect(
      readSecretWithFallback(path, envSecret, 'BACKUP_PASSPHRASE_UNAVAILABLE', 16),
    ).resolves.toBe(fileSecret);
  });

  it('falls back to the environment secret when the file does not exist', async () => {
    const dir = await makeTempDir();
    const missing = join(dir, 'passphrase');

    await expect(
      readSecretWithFallback(missing, `${envSecret}\n`, 'BACKUP_PASSPHRASE_UNAVAILABLE', 16),
    ).resolves.toBe(envSecret);
  });

  it('uses the environment secret when no file path is configured', async () => {
    await expect(
      readSecretWithFallback(undefined, envSecret, 'BACKUP_PASSPHRASE_UNAVAILABLE', 16),
    ).resolves.toBe(envSecret);
  });

  it('rejects a short or NUL-containing environment fallback', async () => {
    const dir = await makeTempDir();
    const missing = join(dir, 'passphrase');

    await expect(
      readSecretWithFallback(missing, 'too-short', 'BACKUP_PASSPHRASE_UNAVAILABLE', 16),
    ).rejects.toThrow('BACKUP_PASSPHRASE_UNAVAILABLE');
    await expect(
      readSecretWithFallback(missing, 'has-nul-byte-\0-123456', 'BACKUP_PASSPHRASE_UNAVAILABLE', 16),
    ).rejects.toThrow('BACKUP_PASSPHRASE_UNAVAILABLE');
    await expect(
      readSecretWithFallback(missing, undefined, 'BACKUP_PASSPHRASE_UNAVAILABLE', 16),
    ).rejects.toThrow('BACKUP_PASSPHRASE_UNAVAILABLE');
  });

  it('does not silently fall back when the secret file exists but is invalid', async () => {
    const dir = await makeTempDir();
    const path = join(dir, 'passphrase');
    await writeFile(path, 'short', { mode: 0o600 });

    await expect(
      readSecretWithFallback(path, envSecret, 'BACKUP_PASSPHRASE_UNAVAILABLE', 16),
    ).rejects.toThrow('BACKUP_PASSPHRASE_UNAVAILABLE');
  });

  it('rejects a directory at the secret file path', async () => {
    const dir = await makeTempDir();
    const subdir = join(dir, 'passphrase');
    await mkdir(subdir);

    await expect(
      readSecretWithFallback(subdir, envSecret, 'BACKUP_PASSPHRASE_UNAVAILABLE', 16),
    ).rejects.toThrow('BACKUP_PASSPHRASE_UNAVAILABLE');
  });

  it('reads valid files via readSecret and rejects unreadable ones', async () => {
    const dir = await makeTempDir();
    const path = join(dir, 'secret');
    await writeFile(path, `${fileSecret}\r\n`, { mode: 0o600 });
    await expect(readSecret(path, 'ERR', 16)).resolves.toBe(fileSecret);

    if (process.getuid?.() !== 0) {
      await chmod(path, 0o000);
      await expect(readSecretWithFallback(path, envSecret, 'BACKUP_PASSPHRASE_UNAVAILABLE', 16))
        .rejects.toThrow('BACKUP_PASSPHRASE_UNAVAILABLE');
      await chmod(path, 0o600);
    }
  });
});
