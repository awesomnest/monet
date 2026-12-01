import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileTypeFromBuffer } from 'file-type';
import heicDecode from 'heic-decode';
import sharp from 'sharp';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import { extractReceiptUid, QrError } from './qr.js';

/**
 * Reads the eKasa receipt identifier from a photo (plan EPIC-004, slice B). The image lives in memory
 * only. Nothing here writes it anywhere, and nothing from it is logged.
 */

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export type ImageFailure = 'UNSUPPORTED_IMAGE_TYPE' | 'IMAGE_CORRUPT' | 'QR_NOT_FOUND' | 'QR_INVALID' | 'NOT_A_RECEIPT_QR';

export class ImageQrError extends Error {
  constructor(public readonly reason: ImageFailure) {
    super(reason);
  }
}

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/heic', 'image/heif']);
const READER_OPTIONS: ReaderOptions = {
  formats: ['QRCode'],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  maxNumberOfSymbols: 3,
};

// zxing-wasm downloads its .wasm file from a CDN by default. The file is read from node_modules instead,
// so decoding works offline and no request leaves the server.
let ready: Promise<unknown> | null = null;
function prepareDecoder(): Promise<unknown> {
  ready ??= (async () => {
    const wasmPath = createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm');
    const wasmBinary = readFileSync(wasmPath);
    await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  })();
  return ready;
}

// One decode at a time, so a burst of uploads cannot use all the memory and CPU of a small server.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

/** Decodes the file into a PNG that the barcode reader accepts. EXIF rotation applied, metadata dropped. */
async function toBase(buf: Buffer, mime: string): Promise<Buffer> {
  try {
    if (mime === 'image/heic' || mime === 'image/heif') {
      const { width, height, data } = await heicDecode({ buffer: buf });
      return await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } })
        .png()
        .toBuffer();
    }
    return await sharp(buf).rotate().png().toBuffer();
  } catch {
    throw new ImageQrError('IMAGE_CORRUPT');
  }
}

/** The nine bounded attempts from the slice A spike. The worst sample file needed about 3 s. */
async function* attempts(base: Buffer): AsyncGenerator<Buffer> {
  yield base;
  for (const angle of [90, 180, 270]) yield await sharp(base).rotate(angle).png().toBuffer();
  for (const angle of [0, 90, 180, 270]) {
    yield await sharp(base).rotate(angle).resize({ width: 3000, withoutEnlargement: true }).png().toBuffer();
  }
  yield await sharp(base).grayscale().normalise().threshold(128).png().toBuffer();
}

async function decodeBuffer(buf: Buffer): Promise<string> {
  const type = await fileTypeFromBuffer(buf);
  if (!type || !IMAGE_MIMES.has(type.mime)) throw new ImageQrError('UNSUPPORTED_IMAGE_TYPE');

  await prepareDecoder();
  const base = await toBase(buf, type.mime);

  let sawOtherQr = false;
  for await (const png of attempts(base)) {
    const results = await readBarcodes(new Uint8Array(png), READER_OPTIONS);
    for (const r of results) {
      try {
        return extractReceiptUid(r.text);
      } catch (e) {
        if (!(e instanceof QrError)) throw e;
        sawOtherQr = true;
      }
    }
  }
  throw new ImageQrError(sawOtherQr ? 'NOT_A_RECEIPT_QR' : 'QR_NOT_FOUND');
}

/** Returns the receipt `uid` found in the photo, or throws {@link ImageQrError}. */
export function readReceiptUidFromImage(buf: Buffer): Promise<string> {
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) return Promise.reject(new ImageQrError('IMAGE_CORRUPT'));
  return exclusive(() => decodeBuffer(buf));
}

/**
 * The file name is untrusted input. multer reads it as latin1, so it is converted back to UTF-8.
 * Only the base name is kept, control characters are removed and the length is capped.
 */
export function sanitizeFileName(raw: unknown): string {
  if (typeof raw !== 'string') return 'unnamed';
  let name = raw;
  if (!/[\u0100-\uFFFF]/.test(raw)) {
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD')) name = decoded;
  }
  name = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  return name.slice(0, 255) || 'unnamed';
}
