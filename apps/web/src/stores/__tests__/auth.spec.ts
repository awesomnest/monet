import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { refreshSessionStatus } from '@/api/client'
import { readSessionHint, saveCaptureMetadata, saveSessionHint, readCaptureMetadata } from '@/utils/captureCache'
import { useAuthStore } from '../auth'

vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  refreshSessionStatus: vi.fn<typeof import('@/api/client').refreshSessionStatus>(),
}))

const refreshMock = vi.mocked(refreshSessionStatus)

describe('auth store offline mode', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    refreshMock.mockReset()
  })

  it('enters Offline Capture Mode when refresh is offline and a non-secret sessionHint exists', async () => {
    saveSessionHint({ id: 'u1', role: 'ADULT', locale: 'en', mustChangePassword: false })
    refreshMock.mockResolvedValueOnce({ status: 'offline' })

    const auth = useAuthStore()
    await auth.init()

    expect(auth.offlineMode).toBe(true)
    expect(auth.user).toEqual({ id: 'u1', role: 'ADULT', locale: 'en', mustChangePassword: false })
  })

  it('clears sessionHint and capture metadata on explicit unauthenticated (401)', async () => {
    saveSessionHint({ id: 'u1', role: 'ADULT', locale: 'en', mustChangePassword: false })
    saveCaptureMetadata('u1', false, { accounts: [], cards: [], persons: [{ id: 'p1', name: 'A' }] })
    refreshMock.mockResolvedValueOnce({ status: 'unauthenticated' })

    const auth = useAuthStore()
    await auth.init()

    expect(auth.offlineMode).toBe(false)
    expect(auth.user).toBeNull()
    expect(readSessionHint()).toBeNull()
    expect(readCaptureMetadata('u1')).toBeNull()
  })

  it('reconnects from Offline Capture Mode when server becomes reachable', async () => {
    saveSessionHint({ id: 'u1', role: 'ADULT', locale: 'en', mustChangePassword: false })
    refreshMock
      .mockResolvedValueOnce({ status: 'offline' })
      .mockResolvedValueOnce({
        status: 'ok',
        session: { accessToken: 'tok', user: { id: 'u1', role: 'ADULT', locale: 'en', mustChangePassword: false } },
      })

    const auth = useAuthStore()
    await auth.init()
    expect(auth.offlineMode).toBe(true)

    await expect(auth.reconnect()).resolves.toBe('ok')
    expect(auth.offlineMode).toBe(false)
    expect(auth.user?.id).toBe('u1')
  })
})
