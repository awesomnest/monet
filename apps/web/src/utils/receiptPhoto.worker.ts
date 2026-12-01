import { BarcodeDetector, prepareZXingModule } from 'barcode-detector/ponyfill'
import wasm from 'zxing-wasm/reader/zxing_reader.wasm?url'
import { toReceiptId } from './receipts'

export type PhotoQrFailureReason = 'NOT_A_RECEIPT_QR' | 'QR_NOT_FOUND' | 'IMAGE_UNREADABLE'

export type PhotoQrDecodeResult =
  | { ok: true; uid: string }
  | { ok: false; reason: PhotoQrFailureReason }

prepareZXingModule({
  overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasm : prefix + path) },
  fireImmediately: false,
})

interface Detector {
  detect(source: ImageBitmap | OffscreenCanvas): Promise<{ rawValue: string }[]>
}

const zxingDetector: Detector = new BarcodeDetector({ formats: ['qr_code'] })
let nativeDetector: Detector | null | undefined

function getNativeDetector(): Detector | null {
  if (nativeDetector !== undefined) return nativeDetector
  const ctor = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector
  if (ctor) {
    try {
      nativeDetector = new ctor({ formats: ['qr_code'] })
      return nativeDetector
    } catch {
      // Fall back to ZXing WASM only.
    }
  }
  nativeDetector = null
  return null
}

async function detectSource(source: ImageBitmap | OffscreenCanvas): Promise<{ uid: string | null; sawOtherQr: boolean }> {
  let sawOtherQr = false
  const detectors = [getNativeDetector(), zxingDetector].filter((d): d is Detector => d !== null)
  for (const detector of detectors) {
    try {
      const codes = await detector.detect(source)
      for (const { rawValue } of codes) {
        const uid = toReceiptId(rawValue)
        if (uid) return { uid, sawOtherQr: false }
        if (rawValue.trim()) sawOtherQr = true
      }
    } catch {
      // Try next detector/pass.
    }
  }
  return { uid: null, sawOtherQr }
}

function drawScaled(photo: ImageBitmap, maxEdge: number): OffscreenCanvas | null {
  if (typeof OffscreenCanvas === 'undefined') return null
  const longest = Math.max(photo.width, photo.height)
  const scale = longest > maxEdge ? maxEdge / longest : 1
  const width = Math.max(1, Math.round(photo.width * scale))
  const height = Math.max(1, Math.round(photo.height * scale))
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(photo, 0, 0, width, height)
  return canvas
}

/** Boosts contrast / binarizes faded thermal paper receipts for a fallback QR pass. */
function enhanceContrast(canvas: OffscreenCanvas): boolean {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return false
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const data = image.data
  let sum = 0
  const pixels = data.length / 4
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!
  }
  const threshold = Math.max(60, Math.min(200, (sum / Math.max(1, pixels)) * 0.9))
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!
    const v = lum < threshold ? 0 : 255
    data[i] = v
    data[i + 1] = v
    data[i + 2] = v
  }
  ctx.putImageData(image, 0, 0)
  return true
}

async function decodeFile(file: File): Promise<PhotoQrDecodeResult> {
  let photo: ImageBitmap | undefined
  try {
    photo = await createImageBitmap(file)
  } catch {
    return { ok: false, reason: 'IMAGE_UNREADABLE' }
  }

  let sawOtherQr = false
  try {
    // Pass 1: full resolution.
    const pass1 = await detectSource(photo)
    if (pass1.uid) return { ok: true, uid: pass1.uid }
    sawOtherQr ||= pass1.sawOtherQr

    // Pass 2: downscaled copy (helps 12MP+ phone photos where dense noise hides finder patterns).
    if (Math.max(photo.width, photo.height) > 2048) {
      const scaled = drawScaled(photo, 2048)
      if (scaled) {
        const pass2 = await detectSource(scaled)
        if (pass2.uid) return { ok: true, uid: pass2.uid }
        sawOtherQr ||= pass2.sawOtherQr
      }
    }

    // Pass 3: high-contrast binarized pass (helps faded/creased thermal receipts).
    const contrastCanvas = drawScaled(photo, 1400)
    if (contrastCanvas && enhanceContrast(contrastCanvas)) {
      const pass3 = await detectSource(contrastCanvas)
      if (pass3.uid) return { ok: true, uid: pass3.uid }
      sawOtherQr ||= pass3.sawOtherQr
    }

    return { ok: false, reason: sawOtherQr ? 'NOT_A_RECEIPT_QR' : 'QR_NOT_FOUND' }
  } finally {
    photo.close()
  }
}

self.addEventListener('message', async (event: MessageEvent<File>) => {
  self.postMessage(await decodeFile(event.data))
})
