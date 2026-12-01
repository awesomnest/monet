import type { PhotoQrDecodeResult } from './receiptPhoto.worker'

export type { PhotoQrDecodeResult, PhotoQrFailureReason } from './receiptPhoto.worker'

let worker: Worker | null = null
let chain: Promise<unknown> = Promise.resolve()

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  worker ??= new Worker(new URL('./receiptPhoto.worker.ts', import.meta.url), { type: 'module' })
  return worker
}

/**
 * Decodes an eKasa receipt QR code from a photo entirely on the device.
 * Serializes worker requests so a single WebAssembly decoder handles multiple chosen photos cleanly.
 */
export function decodePhotoQr(file: File): Promise<PhotoQrDecodeResult> {
  const run = async (): Promise<PhotoQrDecodeResult> => {
    const decoder = getWorker()
    if (!decoder) return { ok: false, reason: 'IMAGE_UNREADABLE' }
    return new Promise<PhotoQrDecodeResult>((resolve) => {
      const timer = setTimeout(() => {
        decoder.terminate()
        worker = null
        resolve({ ok: false, reason: 'QR_NOT_FOUND' })
      }, 15_000)

      decoder.onmessage = (event: MessageEvent<PhotoQrDecodeResult | string | null>) => {
        clearTimeout(timer)
        const data = event.data
        if (typeof data === 'string') {
          resolve({ ok: true, uid: data })
        } else if (data && typeof data === 'object' && 'ok' in data) {
          resolve(data)
        } else {
          resolve({ ok: false, reason: 'QR_NOT_FOUND' })
        }
      }
      decoder.onerror = () => {
        clearTimeout(timer)
        decoder.terminate()
        worker = null
        resolve({ ok: false, reason: 'IMAGE_UNREADABLE' })
      }
      decoder.postMessage(file)
    })
  }

  const next = chain.then(run, run)
  chain = next.then(() => undefined, () => undefined)
  return next
}
