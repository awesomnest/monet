import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { qrPng } from '../../test/qr-png.js';
import { ImageQrError, readReceiptUidFromImage, sanitizeFileName } from './image-qr.js';

const UID = 'O-0123456789ABCDEF0123456789ABCDEF';

const reason = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof ImageQrError ? e.reason : 'OTHER';
  }
  return 'NONE';
};

describe('readReceiptUidFromImage', () => {
  it('reads the identifier from a PNG', async () => {
    expect(await readReceiptUidFromImage(await qrPng(UID))).toBe(UID);
  });

  it('reads a JPEG and a rotated photo', async () => {
    const png = await qrPng(UID);
    const jpeg = await sharp(png).jpeg().toBuffer();
    expect(await readReceiptUidFromImage(jpeg)).toBe(UID);
    const turned = await sharp(png).rotate(90).png().toBuffer();
    expect(await readReceiptUidFromImage(turned)).toBe(UID);
  });

  it('accepts a lower-case identifier with the printed UID: label', async () => {
    expect(await readReceiptUidFromImage(await qrPng(`UID:${UID.toLowerCase()}`))).toBe(UID);
  });

  it('says NOT_A_RECEIPT_QR for a QR code that is not a receipt', async () => {
    expect(await reason(readReceiptUidFromImage(await qrPng('https://example.com')))).toBe('NOT_A_RECEIPT_QR');
  });

  it('says QR_NOT_FOUND for an image without a QR code', async () => {
    const blank = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#ffffff' } }).png().toBuffer();
    expect(await reason(readReceiptUidFromImage(blank))).toBe('QR_NOT_FOUND');
  });

  it('rejects files that are not images by their signature, whatever the name says', async () => {
    expect(await reason(readReceiptUidFromImage(Buffer.from('%PDF-1.7 not an image')))).toBe('UNSUPPORTED_IMAGE_TYPE');
    expect(await reason(readReceiptUidFromImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')))).toBe(
      'UNSUPPORTED_IMAGE_TYPE',
    );
  });

  it('says IMAGE_CORRUPT for an empty or truncated image', async () => {
    expect(await reason(readReceiptUidFromImage(Buffer.alloc(0)))).toBe('IMAGE_CORRUPT');
    const png = await qrPng(UID);
    expect(await reason(readReceiptUidFromImage(png.subarray(0, 40)))).toBe('IMAGE_CORRUPT');
  });

  it('handles several uploads at once, one decode at a time', async () => {
    const png = await qrPng(UID);
    const results = await Promise.all([1, 2, 3].map(() => readReceiptUidFromImage(png)));
    expect(results).toEqual([UID, UID, UID]);
  });
});

describe('sanitizeFileName', () => {
  it('keeps the base name only', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('C:\\Users\\me\\IMG_1.jpg')).toBe('IMG_1.jpg');
  });

  it('removes control and direction characters and caps the length', () => {
    expect(sanitizeFileName('a\u0000b\u202Ec.jpg')).toBe('abc.jpg');
    expect(sanitizeFileName('x'.repeat(400))).toHaveLength(255);
  });

  it('converts the latin1 name that multer produces back to UTF-8', () => {
    const asMulterSeesIt = Buffer.from('účet č1.jpg', 'utf8').toString('latin1');
    expect(sanitizeFileName(asMulterSeesIt)).toBe('účet č1.jpg');
  });

  it('falls back to a placeholder', () => {
    expect(sanitizeFileName('')).toBe('unnamed');
    expect(sanitizeFileName(undefined)).toBe('unnamed');
    expect(sanitizeFileName('/')).toBe('unnamed');
  });
});

/** Runs over the git-ignored photos in `samples/`, when present. Prints counts only. */
const dir = resolve(__dirname, '../../../../samples');
const photos = existsSync(dir) ? readdirSync(dir).filter((f) => /\.jpe?g$/i.test(f)) : [];

describe.skipIf(photos.length === 0)('real receipt photos (local only)', () => {
  it('reads all but a few of them', async () => {
    let ok = 0;
    let notReceipt = 0;
    for (const f of photos) {
      try {
        await readReceiptUidFromImage(readFileSync(join(dir, f)));
        ok++;
      } catch (e) {
        if (e instanceof ImageQrError && e.reason === 'NOT_A_RECEIPT_QR') notReceipt++;
      }
    }
    expect(ok).toBeGreaterThanOrEqual(photos.length - 3);
    expect(notReceipt).toBeLessThanOrEqual(1);
  }, 180_000);
});
