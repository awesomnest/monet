import { afterEach, describe, expect, it, vi } from 'vitest'
import { consumeSharedReceipt } from '../shareTarget'

function stubCaches(initial?: Record<string, Response>) {
  const buckets = new Map<string, Map<string, Response>>()
  if (initial) {
    buckets.set('monet-share-handoff', new Map(Object.entries(initial)))
  }
  const deleted: string[] = []
  vi.stubGlobal('caches', {
    open: async (name: string) => {
      if (!buckets.has(name)) buckets.set(name, new Map())
      const map = buckets.get(name)!
      return {
        match: async (key: string) => map.get(key)?.clone(),
      }
    },
    delete: async (name: string) => {
      deleted.push(name)
      return buckets.delete(name)
    },
  })
  return { buckets, deleted }
}

describe('consumeSharedReceipt', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns an empty payload when Cache API is unavailable', async () => {
    vi.stubGlobal('caches', undefined)
    await expect(consumeSharedReceipt()).resolves.toEqual({ files: [], text: '' })
  })

  it('reconstructs shared files and text and deletes the handoff cache immediately', async () => {
    const { buckets, deleted } = stubCaches({
      '/__monet-share__/meta.json': new Response(JSON.stringify({
        files: [{ key: '/__monet-share__/file-0', name: 'bill.jpg', type: 'image/jpeg' }],
        text: '  O-12345  ',
        createdAt: Date.now(),
      })),
      '/__monet-share__/file-0': new Response('jpeg-data', { headers: { 'Content-Type': 'image/jpeg' } }),
    })

    const payload = await consumeSharedReceipt()
    expect(payload.files).toHaveLength(1)
    expect(payload.files[0]!.name).toBe('bill.jpg')
    expect(payload.files[0]!.type).toBe('image/jpeg')
    expect(payload.files[0]!.size).toBe(9)
    expect(payload.text).toBe('O-12345')
    expect(deleted).toEqual(['monet-share-handoff'])
    expect(buckets.has('monet-share-handoff')).toBe(false)
  })

  it('discards stale share payloads older than 5 minutes and still clears cache', async () => {
    const { deleted } = stubCaches({
      '/__monet-share__/meta.json': new Response(JSON.stringify({
        files: [{ key: '/__monet-share__/file-0', name: 'old.jpg', type: 'image/jpeg' }],
        createdAt: Date.now() - 10 * 60 * 1000,
      })),
      '/__monet-share__/file-0': new Response('old-data'),
    })

    const payload = await consumeSharedReceipt()
    expect(payload).toEqual({ files: [], text: '' })
    expect(deleted).toEqual(['monet-share-handoff'])
  })

  it('returns empty payload cleanly on malformed metadata', async () => {
    const { deleted } = stubCaches({
      '/__monet-share__/meta.json': new Response('{bad-json'),
    })

    await expect(consumeSharedReceipt()).resolves.toEqual({ files: [], text: '' })
    expect(deleted).toEqual(['monet-share-handoff'])
  })
})
