import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/writer';

/**
 * Draws a QR code as a PNG for the tests. zxing-wasm fetches its .wasm file from a CDN by default,
 * so the writer is started from the copy in node_modules and the tests run without a network.
 */
let ready: Promise<unknown> | null = null;
const prepare = () =>
  (ready ??= prepareZXingModule({
    overrides: { wasmBinary: readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm')) },
    fireImmediately: true,
  }));

export async function qrPng(text: string): Promise<Buffer> {
  await prepare();
  const { image } = await writeBarcode(text, { format: 'QRCode', scale: 8, withQuietZones: true });
  return Buffer.from(await image!.arrayBuffer());
}
