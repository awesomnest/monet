import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const initMock = vi.fn<() => Promise<void>>()

vi.mock('@/api/client', () => ({
  api: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  setSessionLostHandler: vi.fn<(handler: () => void) => void>(),
  setAccessToken: vi.fn<(token: string | null) => void>(),
}))

import router from '../index'
import { useAuthStore } from '@/stores/auth'

describe('router navigation guards', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.clear()
    auth.init = initMock.mockResolvedValue(undefined)
    await router.push('/login')
    await router.isReady()
  })

  it('redirects unauthenticated visitors to login and preserves upload query flag', async () => {
    await router.push('/transactions')
    expect(router.currentRoute.value.name).toBe('login')

    await router.push('/upload?shoppingListId=abc')
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query).toMatchObject({ upload: '1', shoppingListId: 'abc' })
  })

  it('locks bootstrap sessions to /bootstrap only', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'bootstrap', role: 'ADMIN', locale: 'en', mustChangePassword: false, bootstrap: true }

    await router.push('/transactions')
    expect(router.currentRoute.value.name).toBe('bootstrap')
  })

  it('locks users with mustChangePassword=true to /password', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u1', role: 'ADULT', locale: 'en', mustChangePassword: true }

    await router.push('/events')
    expect(router.currentRoute.value.name).toBe('password')
  })

  it('restricts CHILD to /upload and /shopping and blocks money and admin routes', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'child-1', role: 'CHILD', locale: 'en', mustChangePassword: false }

    await router.push('/')
    expect(router.currentRoute.value.name).toBe('upload')

    await router.push('/shopping')
    expect(router.currentRoute.value.name).toBe('shopping')

    await router.push('/transactions')
    expect(router.currentRoute.value.name).toBe('upload')

    await router.push('/reports')
    expect(router.currentRoute.value.name).toBe('upload')

    await router.push('/users')
    expect(router.currentRoute.value.name).toBe('upload')
  })

  it('allows ADULT on money routes but redirects away from ADMIN-only routes', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'adult-1', role: 'ADULT', locale: 'en', mustChangePassword: false }

    await router.push('/transactions')
    expect(router.currentRoute.value.name).toBe('transactions')

    await router.push('/shopping')
    expect(router.currentRoute.value.name).toBe('shopping')

    await router.push('/users')
    expect(router.currentRoute.value.name).toBe('home')

    await router.push('/settings/ai')
    expect(router.currentRoute.value.name).toBe('home')
  })

  it('allows ADMIN on admin-only routes and redirects /password to /settings/password when unlocked', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'admin-1', role: 'ADMIN', locale: 'en', mustChangePassword: false }

    await router.push('/users')
    expect(router.currentRoute.value.name).toBe('users')

    await router.push('/password')
    expect(router.currentRoute.value.name).toBe('settings-password')
  })

  it('opens standalone /notifications for CHILD and sends money users to /settings/notifications', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'child-1', role: 'CHILD', locale: 'en', mustChangePassword: false }
    await router.push('/notifications')
    expect(router.currentRoute.value.name).toBe('notifications')

    await router.push('/settings/notifications')
    expect(router.currentRoute.value.name).not.toBe('settings-notifications')

    auth.user = { id: 'adult-1', role: 'ADULT', locale: 'en', mustChangePassword: false }
    await router.push('/notifications')
    expect(router.currentRoute.value.name).toBe('settings-notifications')
  })

  it('routes offline-mode users exclusively to /upload', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'adult-1', role: 'ADULT', locale: 'en', mustChangePassword: false }
    auth.offlineMode = true

    await router.push('/transactions')
    expect(router.currentRoute.value.name).toBe('upload')
  })
})
