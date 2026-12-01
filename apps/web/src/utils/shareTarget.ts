const SHARE_CACHE = 'monet-share-handoff'
const SHARE_META_URL = '/__monet-share__/meta.json'
const MAX_HANDOFF_AGE_MS = 5 * 60 * 1000

interface SharedMeta {
  files?: Array<{ key: string; name: string; type: string }>
  title?: string
  text?: string
  url?: string
  createdAt?: number
}

export interface SharedReceiptPayload {
  files: File[]
  text: string
}

/**
 * Consumes and immediately deletes any receipt image(s) or text stashed by the Service Worker's
 * Web Share Target (/share-target). Returns an empty payload if nothing is waiting or Cache API is unavailable.
 */
export async function consumeSharedReceipt(): Promise<SharedReceiptPayload> {
  if (typeof caches === 'undefined') return { files: [], text: '' }
  try {
    const cache = await caches.open(SHARE_CACHE)
    const metaRes = await cache.match(SHARE_META_URL)
    if (!metaRes) return { files: [], text: '' }

    const meta = (await metaRes.json()) as SharedMeta
    if (typeof meta.createdAt === 'number' && Date.now() - meta.createdAt > MAX_HANDOFF_AGE_MS) {
      return { files: [], text: '' }
    }

    const files: File[] = []
    for (const entry of meta.files ?? []) {
      const fileRes = await cache.match(entry.key)
      if (!fileRes) continue
      const bytes = await fileRes.arrayBuffer()
      if (bytes.byteLength <= 0) continue
      const type = entry.type || fileRes.headers.get('content-type') || 'image/jpeg'
      files.push(new File([bytes], entry.name || 'shared-receipt.jpg', { type }))
    }

    const text = [meta.text, meta.url, meta.title]
      .map((part) => (typeof part === 'string' ? part.trim() : ''))
      .find(Boolean) ?? ''

    return { files, text }
  } catch {
    return { files: [], text: '' }
  } finally {
    await caches.delete(SHARE_CACHE).catch(() => undefined)
  }
}
