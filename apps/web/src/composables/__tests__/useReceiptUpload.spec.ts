import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { useOutboxStore } from '@/stores/outbox'
import { resetOutboxMemoryFallback } from '@/utils/offlineOutbox'
import { decodePhotoQr } from '@/utils/photoQr'
import { useReceiptUpload } from '../useReceiptUpload'

vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: vi.fn<typeof import('@/api/client').api>(),
}))
vi.mock('@/utils/photoQr', () => ({
  decodePhotoQr: vi.fn<typeof import('@/utils/photoQr').decodePhotoQr>(),
}))

const apiMock = vi.mocked(api)
const decodeMock = vi.mocked(decodePhotoQr)

const UID1 = 'O-0123456789ABCDEF0123456789ABCDEF'
const UID2 = 'O-FEDCBA9876543210FEDCBA9876543210'
const UID3 = 'O-11111111111111111111111111111111'
const png = (name = 'a.png') => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' })
const settle = () => new Promise((r) => setTimeout(r, 15))
const adult = { accountId: 'acc-1', beneficiaryId: null, child: false }
const child = { accountId: 'acc-1', beneficiaryId: 'p-1', child: true }

describe('useReceiptUpload (code-only offline outbox)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetOutboxMemoryFallback()
    apiMock.mockReset()
    decodeMock.mockReset()
    const auth = useAuthStore()
    auth.user = { id: 'user-1', role: 'ADULT', locale: 'en', mustChangePassword: false }
    auth.offlineMode = false
  })

  it('decodes a photo on-device and sends only the UID with Idempotency-Key (never photo bytes)', async () => {
    decodeMock.mockResolvedValueOnce({ ok: true, uid: UID1 })
    apiMock.mockResolvedValueOnce({ id: 'r1', status: 'PROCESSED', failureReason: null })
    const up = useReceiptUpload(() => adult)

    up.addFiles([png()])
    await settle()

    expect(apiMock).toHaveBeenCalledTimes(1)
    const [method, path, body, headers] = apiMock.mock.calls[0]!
    expect([method, path]).toEqual(['POST', '/receipts'])
    expect(body).toEqual({ qrPayload: UID1, accountId: 'acc-1' })
    expect(headers?.['Idempotency-Key']).toBeTruthy()
    expect(up.photoAlert.value).toBeNull()
    expect(up.entries.value[0]).toMatchObject({ state: 'finished', outcome: 'done', receiptId: 'r1', queued: false })
  })

  it('alerts to retake and queues nothing when on-device photo QR decoding fails', async () => {
    decodeMock.mockResolvedValueOnce({ ok: false, reason: 'QR_NOT_FOUND' })
    const up = useReceiptUpload(() => adult)

    up.addFiles([png('blurry.png')])
    await settle()

    expect(apiMock).not.toHaveBeenCalled()
    expect(up.entries.value).toHaveLength(0)
    expect(up.photoAlert.value).toEqual({ fileName: 'blurry.png', reason: 'QR_NOT_FOUND' })
  })

  it('distinguishes non-receipt QR codes in the retake alert', async () => {
    decodeMock.mockResolvedValueOnce({ ok: false, reason: 'NOT_A_RECEIPT_QR' })
    const up = useReceiptUpload(() => adult)

    up.addFiles([png('wifi-qr.png')])
    await settle()

    expect(apiMock).not.toHaveBeenCalled()
    expect(up.photoAlert.value).toEqual({ fileName: 'wifi-qr.png', reason: 'NOT_A_RECEIPT_QR' })
  })

  it('never sends an account for a CHILD, but sends the beneficiary', async () => {
    decodeMock.mockResolvedValueOnce({ ok: true, uid: UID1 })
    apiMock.mockResolvedValue({ id: 'r1', status: 'NEEDS_REVIEW', failureReason: null })
    const up = useReceiptUpload(() => child)

    up.addFiles([png()])
    up.addCode(UID2)
    await settle()

    expect(apiMock).toHaveBeenCalledTimes(2)
    expect(apiMock.mock.calls[0]![2]).toEqual({ qrPayload: UID1, beneficiaryId: 'p-1' })
    expect(apiMock.mock.calls[1]![2]).toEqual({ qrPayload: UID2, beneficiaryId: 'p-1' })
    expect(up.entries.value.map((e) => e.outcome)).toEqual(['review', 'review'])
  })

  it('normalizes typed codes and refuses text that is not a receipt code', async () => {
    apiMock.mockResolvedValueOnce({ id: 'r1', status: 'PROCESSED', failureReason: null })
    const up = useReceiptUpload(() => adult)

    expect(up.addCode('https://example.com')).toBe(false)
    expect(up.addCode(`uid: ${UID1.toLowerCase()}`)).toBe(true)
    await settle()

    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(apiMock.mock.calls[0]![2]).toEqual({ qrPayload: UID1, accountId: 'acc-1' })
    expect(up.entries.value[0]!.label).toBe(`O-…${UID1.slice(-6)}`)
  })

  it('keeps unsent codes persisted in outbox on network failure and retries with the same Idempotency-Key', async () => {
    apiMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ id: 'r1', status: 'PROCESSED', failureReason: null })

    const up = useReceiptUpload(() => adult)
    up.addCode(UID1)
    await settle()

    expect(up.entries.value).toHaveLength(1)
    expect(up.entries.value[0]).toMatchObject({ queued: true, state: 'waiting', code: 'network' })
    const firstKey = apiMock.mock.calls[0]![3]!['Idempotency-Key']

    // Reconnect flush retries with the exact same Idempotency-Key.
    await useOutboxStore().flush()
    await settle()

    expect(apiMock).toHaveBeenCalledTimes(2)
    expect(apiMock.mock.calls[1]![3]!['Idempotency-Key']).toBe(firstKey)
    expect(up.entries.value[0]).toMatchObject({ queued: false, state: 'finished', outcome: 'done', receiptId: 'r1' })
  })

  it('deduplicates a receipt code already waiting in the outbox', async () => {
    apiMock.mockRejectedValue(new TypeError('offline'))
    const up = useReceiptUpload(() => adult)

    up.addCode(UID1)
    await settle()
    up.addCode(UID1)
    await settle()

    expect(up.entries.value).toHaveLength(1)
    expect(up.notice.value).toBe('alreadyQueued')
  })

  it('marks permanent 4xx errors as failed without stopping the next queued receipt', async () => {
    apiMock
      .mockRejectedValueOnce(new ApiError(400, 'INVALID_ACCOUNT'))
      .mockResolvedValueOnce({ id: 'r2', status: 'DUPLICATE', failureReason: null })

    const up = useReceiptUpload(() => adult)
    up.addCode(UID1)
    up.addCode(UID2)
    await settle()

    expect(up.entries.value).toHaveLength(2)
    expect(up.entries.value[0]).toMatchObject({ queued: true, outcome: 'error', code: 'INVALID_ACCOUNT' })
    expect(up.entries.value[1]).toMatchObject({ queued: false, outcome: 'duplicate', receiptId: 'r2' })
  })

  it('refuses unsupported files before decoding and continues with the next photo', async () => {
    decodeMock.mockResolvedValueOnce({ ok: true, uid: UID3 })
    apiMock.mockResolvedValueOnce({ id: 'r3', status: 'PROCESSED', failureReason: null })
    const up = useReceiptUpload(() => adult)

    up.addFiles([new File(['x'], 'a.pdf', { type: 'application/pdf' }), png('b.png')])
    await settle()

    expect(decodeMock).toHaveBeenCalledTimes(1)
    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(up.entries.value[0]!.outcome).toBe('done')
  })

  it('clears finished entries while keeping pending offline items intact', async () => {
    apiMock
      .mockResolvedValueOnce({ id: 'r1', status: 'PROCESSED', failureReason: null })
      .mockRejectedValueOnce(new TypeError('offline'))

    const up = useReceiptUpload(() => adult)
    up.addCode(UID1)
    await settle()
    up.addCode(UID2)
    await settle()

    expect(up.entries.value).toHaveLength(2)
    up.clearFinished()
    expect(up.entries.value).toHaveLength(1)
    expect(up.entries.value[0]!.queued).toBe(true)
  })

  it('keeps decoding subsequent photos if queuing an earlier photo throws unexpectedly', async () => {
    const outbox = useOutboxStore()
    vi.spyOn(outbox, 'enqueue').mockRejectedValueOnce(new Error('storage failure'))
    decodeMock
      .mockResolvedValueOnce({ ok: true, uid: UID1 })
      .mockResolvedValueOnce({ ok: true, uid: UID2 })
    apiMock.mockResolvedValueOnce({ id: 'r2', status: 'PROCESSED', failureReason: null })

    const up = useReceiptUpload(() => adult)
    up.addFiles([png('first.png')])
    await settle()
    expect(up.decoding.value).toBe(0)

    up.addFiles([png('second.png')])
    await settle()
    expect(up.decoding.value).toBe(0)
    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(apiMock.mock.calls[0]![2]).toEqual({ qrPayload: UID2, accountId: 'acc-1' })
  })
})
