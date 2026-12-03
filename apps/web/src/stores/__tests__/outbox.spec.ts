import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { resetOutboxMemoryFallback } from '@/utils/offlineOutbox'
import { useOutboxStore } from '../outbox'

vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: vi.fn<typeof import('@/api/client').api>(),
}))

const apiMock = vi.mocked(api)
const UID1 = 'O-0123456789ABCDEF0123456789ABCDEF'
const UID2 = 'O-FEDCBA9876543210FEDCBA9876543210'
const settle = () => new Promise((r) => setTimeout(r, 15))

describe('outbox store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetOutboxMemoryFallback()
    apiMock.mockReset()
    const auth = useAuthStore()
    auth.user = { id: 'user-1', role: 'ADULT', locale: 'en', mustChangePassword: false }
    auth.offlineMode = false
  })

  it('still flushes newly enqueued receipts after an earlier flush on an empty outbox', async () => {
    apiMock.mockResolvedValueOnce({ id: 'r1', status: 'PROCESSED', failureReason: null })
    const outbox = useOutboxStore()

    await outbox.load('user-1')
    await outbox.flush()

    await outbox.enqueue(UID1, { accountId: 'acc-1', beneficiaryId: null, child: false })
    await settle()

    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(apiMock).toHaveBeenCalledWith(
      'POST',
      '/receipts',
      { qrPayload: UID1, accountId: 'acc-1' },
      expect.objectContaining({ 'Idempotency-Key': expect.any(String) }),
    )
    expect(outbox.items).toHaveLength(0)
  })

  it('still flushes after flush() ran before load() on an empty outbox', async () => {
    apiMock.mockResolvedValueOnce({ id: 'r1', status: 'PROCESSED', failureReason: null })
    const outbox = useOutboxStore()

    await outbox.flush()
    await outbox.enqueue(UID1, { accountId: 'acc-1', beneficiaryId: null, child: false })
    await settle()

    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(outbox.items).toHaveLength(0)
  })

  it('recovers activeFlush if offline reconnect fails so a later flush sends queued receipts', async () => {
    apiMock.mockResolvedValueOnce({ id: 'r1', status: 'PROCESSED', failureReason: null })
    const auth = useAuthStore()
    const outbox = useOutboxStore()

    auth.offlineMode = true
    vi.spyOn(auth, 'reconnect')
      .mockResolvedValueOnce('offline')
      .mockResolvedValueOnce('offline')
      .mockImplementationOnce(async () => {
        auth.offlineMode = false
        return 'ok'
      })

    await outbox.load('user-1')
    await outbox.enqueue(UID1, { accountId: 'acc-1', beneficiaryId: null, child: false })
    await settle()
    expect(apiMock).not.toHaveBeenCalled()

    await outbox.flush()
    expect(apiMock).not.toHaveBeenCalled()

    await outbox.flush()
    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(outbox.items).toHaveLength(0)
  })

  it('does not reset an actively syncing item when load() is called concurrently', async () => {
    let resolveApi!: (value: unknown) => void
    apiMock.mockImplementationOnce(() => new Promise((resolve) => { resolveApi = resolve }))

    const outbox = useOutboxStore()
    await outbox.load('user-1')
    await outbox.enqueue(UID2, { accountId: 'acc-1', beneficiaryId: null, child: false })

    // Wait until POST /receipts is in flight (item is now 'syncing').
    await settle()
    expect(outbox.syncing).toBe(true)
    expect(outbox.items[0]?.status).toBe('syncing')

    await outbox.load('user-1')
    expect(outbox.items[0]?.status).toBe('syncing')

    resolveApi({ id: 'r2', status: 'PROCESSED', failureReason: null })
    await settle()
    expect(outbox.syncing).toBe(false)
    expect(outbox.items).toHaveLength(0)
  })
})
