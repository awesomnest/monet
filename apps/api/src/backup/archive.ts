import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { openArchive } from './backup-files.js';

const MAGIC = Buffer.from('MONETBK1');
const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const HEADER_BYTES = MAGIC.length + SALT_BYTES + NONCE_BYTES;
const TAG_BYTES = 16;
const CHECKSUM_BYTES = 32;

function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase, salt, 32, { N: 65_536, r: 8, p: 2, maxmem: 128 * 1024 ** 2 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

// Header (authenticated), encrypted pg_dump followed by its SHA-256, then the GCM tag.
export async function encryptDump(
  dump: Readable, path: string, passphrase: string, signal: AbortSignal,
): Promise<void> {
  const salt = randomBytes(SALT_BYTES);
  const nonce = randomBytes(NONCE_BYTES);
  const header = Buffer.concat([MAGIC, salt, nonce]);
  const key = await deriveKey(passphrase, salt);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  key.fill(0);
  cipher.setAAD(header);

  async function* encrypt() {
    const checksum = createHash('sha256');
    yield header;
    for await (const chunk of dump as AsyncIterable<Buffer>) {
      checksum.update(chunk);
      yield cipher.update(chunk);
    }
    yield cipher.update(checksum.digest());
    yield cipher.final();
    yield cipher.getAuthTag();
  }
  await pipeline(Readable.from(encrypt()), createWriteStream(path, { mode: 0o600, flags: 'wx' }), { signal });
}

// Only a verified archive may be published. A restore writes the decrypted dump to a
// private temporary file and invokes pg_restore only after this entire check returns.
export async function verifyArchive(
  path: string, passphrase: string, signal: AbortSignal, dumpPath?: string,
): Promise<{ checksum: string; size: number }> {
  const { file, size } = await openArchive(path);
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    const tag = Buffer.alloc(TAG_BYTES);
    if (size <= HEADER_BYTES + CHECKSUM_BYTES + TAG_BYTES
      || (await file.read(header, 0, header.length, 0)).bytesRead !== header.length
      || !header.subarray(0, MAGIC.length).equals(MAGIC)
      || (await file.read(tag, 0, tag.length, size - tag.length)).bytesRead !== tag.length) {
      throw new Error('BACKUP_INVALID_ARCHIVE');
    }

    const key = await deriveKey(passphrase, header.subarray(MAGIC.length, MAGIC.length + SALT_BYTES));
    const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length + SALT_BYTES));
    key.fill(0);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    const checksum = createHash('sha256');
    const input = file.createReadStream({ start: HEADER_BYTES, end: size - TAG_BYTES - 1, autoClose: false });
    let expected: Buffer = Buffer.alloc(0);

    async function* decrypt() {
      for await (const encrypted of input as AsyncIterable<Buffer>) {
        const chunk = Buffer.concat([expected, decipher.update(encrypted)]);
        const dataEnd = Math.max(0, chunk.length - CHECKSUM_BYTES);
        expected = chunk.subarray(dataEnd);
        if (dataEnd) {
          const data = chunk.subarray(0, dataEnd);
          checksum.update(data);
          yield data;
        }
      }
      try {
        decipher.final();
      } catch {
        throw new Error('BACKUP_AUTH_FAILED');
      }
    }

    const output = dumpPath
      ? createWriteStream(dumpPath, { mode: 0o600, flags: 'wx' })
      : new Writable({ write(_chunk, _encoding, done) { done(); } });
    await pipeline(Readable.from(decrypt()), output, { signal });
    const actual = checksum.digest();
    if (expected.length !== actual.length || !timingSafeEqual(actual, expected)) {
      throw new Error('BACKUP_CHECKSUM_MISMATCH');
    }
    return { checksum: actual.toString('hex'), size };
  } finally {
    await file.close();
  }
}
