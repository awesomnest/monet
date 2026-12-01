import { beforeEach, describe, expect, it } from 'vitest'
import type { Account } from '@/api/types'
import {
  clearCaptureMetadata,
  clearSessionHint,
  readCaptureMetadata,
  readSessionHint,
  saveCaptureMetadata,
  saveSessionHint,
} from '../captureCache'
import {
  clearOutboxForUser,
  enqueueOutboxReceipt,
  listOutboxReceipts,
  removeOutboxReceipt,
  resetOutboxMemoryFallback,
  updateOutboxReceipt,
} from '../offlineOutbox'

const UID1 = 'O-0123456789ABCDEF0123456789ABCDEF'
const UID2 = 'O-FEDCBA9876543210FEDCBA9876543210'

describe('captureCache (non-secret offline metadata & session hint)', () => {
  beforeEach(() => localStorage.clear())

  it('stores and clears a non-secret sessionHint, skipping bootstrap or mustChangePassword users', () => {
    saveSessionHint({ id: 'b', role: 'ADMIN', locale: 'en', mustChangePassword: false, bootstrap: true })
    expect(readSessionHint()).toBeNull()

    saveSessionHint({ id: 'm', role: 'ADULT', locale: 'en', mustChangePassword: true })
    expect(readSessionHint()).toBeNull()

    saveSessionHint({ id: 'u1', role: 'ADULT', locale: 'sk', mustChangePassword: false })
    expect(readSessionHint()).toMatchObject({ userId: 'u1', role: 'ADULT', locale: 'sk' })

    clearSessionHint()
    expect(readSessionHint()).toBeNull()
  })

  it('caches only non-secret account/card/person labels for adults and persons only for CHILD', () => {
    const accounts = [
      {
        id: 'acc-1',
        name: 'SLSP',
        currency: 'EUR',
        type: 'BANK',
        openingBalance: '5000.00',
        balance: '4231.50',
        defaultAffectsBalance: true,
        isActive: true,
      } as unknown as Account,
    ]
    const cards = [
      { id: 'c1', accountId: 'acc-1', label: 'Visa', archivedAt: null, holderPersonIds: ['p1'] },
      { id: 'c2', accountId: 'acc-1', label: 'Old', archivedAt: '2026-01-01', holderPersonIds: [] },
    ]
    const persons = [{ id: 'p1', name: 'Alice' }]

    saveCaptureMetadata('adult-1', false, { accounts, cards: cards as never, persons })
    const adultCache = readCaptureMetadata('adult-1')
    expect(adultCache?.accounts).toEqual([{ id: 'acc-1', name: 'SLSP', defaultAffectsBalance: true }])
    expect(adultCache?.cards).toEqual([{ id: 'c1', accountId: 'acc-1', label: 'Visa', holderPersonIds: ['p1'] }])
    expect(adultCache?.persons).toEqual([{ id: 'p1', name: 'Alice' }])
    expect(localStorage.getItem('monet.captureMeta.adult-1')).not.toContain('4231.50')

    saveCaptureMetadata('child-1', true, { accounts, cards: cards as never, persons })
    const childCache = readCaptureMetadata('child-1')
    expect(childCache?.accounts).toEqual([])
    expect(childCache?.cards).toEqual([])
    expect(childCache?.persons).toEqual([{ id: 'p1', name: 'Alice' }])

    clearCaptureMetadata('adult-1')
    expect(readCaptureMetadata('adult-1')).toBeNull()
    expect(readCaptureMetadata('child-1')).not.toBeNull()

    clearCaptureMetadata()
    expect(readCaptureMetadata('child-1')).toBeNull()
  })
})

describe('offlineOutbox (code-only receipt queue)', () => {
  beforeEach(() => resetOutboxMemoryFallback())

  it('enqueues, deduplicates per user, updates, removes, and clears cleanly', async () => {
    const first = await enqueueOutboxReceipt({
      userId: 'u1',
      qrPayload: UID1,
      label: 'O-…ABCDEF',
      accountId: 'acc-1',
      paymentInstrumentId: null,
      payerPersonId: null,
      beneficiaryId: null,
      affectsBalance: true,
      child: false,
    })
    expect(first.duplicate).toBe(false)

    const dup = await enqueueOutboxReceipt({
      userId: 'u1',
      qrPayload: UID1,
      label: 'O-…ABCDEF',
      accountId: 'acc-1',
      paymentInstrumentId: null,
      payerPersonId: null,
      beneficiaryId: null,
      affectsBalance: true,
      child: false,
    })
    expect(dup.duplicate).toBe(true)
    expect(dup.item.id).toBe(first.item.id)

    // Another user can queue the same UID independently.
    const other = await enqueueOutboxReceipt({
      userId: 'u2',
      qrPayload: UID1,
      label: 'O-…ABCDEF',
      accountId: null,
      paymentInstrumentId: null,
      payerPersonId: null,
      beneficiaryId: 'p1',
      child: true,
    })
    expect(other.duplicate).toBe(false)

    await enqueueOutboxReceipt({
      userId: 'u1',
      qrPayload: UID2,
      label: 'O-…543210',
      accountId: null,
      paymentInstrumentId: null,
      payerPersonId: null,
      beneficiaryId: null,
      child: false,
    })

    expect(await listOutboxReceipts('u1')).toHaveLength(2)
    expect(await listOutboxReceipts('u2')).toHaveLength(1)

    await updateOutboxReceipt({ ...first.item, status: 'failed', lastError: 'INVALID_ACCOUNT' })
    const afterUpdate = await listOutboxReceipts('u1')
    expect(afterUpdate.find((i) => i.id === first.item.id)).toMatchObject({ status: 'failed', lastError: 'INVALID_ACCOUNT' })

    await removeOutboxReceipt(first.item.id)
    expect(await listOutboxReceipts('u1')).toHaveLength(1)

    await clearOutboxForUser('u1')
    expect(await listOutboxReceipts('u1')).toHaveLength(0)
    expect(await listOutboxReceipts('u2')).toHaveLength(1)
  })
})
