import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, login, refreshSession, setAccessToken, setSessionLostHandler } from '../client'

const json = (status: number, body?: unknown): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('api client', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    setAccessToken(null)
    setSessionLostHandler(() => {})
  })
  afterEach(() => vi.unstubAllGlobals())

  it('sends the in-memory access token and never touches localStorage', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem')
    fetchMock.mockResolvedValueOnce(json(200, { accessToken: 'tok-1', user: { id: 'u', role: 'ADULT', locale: 'sk', mustChangePassword: false } }))
    await login('a@b.c', 'pw')
    fetchMock.mockResolvedValueOnce(json(200, []))
    await api('GET', '/accounts')
    const init = fetchMock.mock.calls[1]![1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-1')
    expect(spy).not.toHaveBeenCalled()
  })

  it('sends a FormData body as it is, without a JSON content type', async () => {
    fetchMock.mockResolvedValueOnce(json(201, { id: 'r' }))
    const form = new FormData()
    form.append('file', new Blob(['x'], { type: 'image/png' }), 'a.png')
    await api('POST', '/receipts/image', form)
    const init = fetchMock.mock.calls[0]![1] as RequestInit
    expect(init.body).toBe(form)
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  })

  it('refreshes once on 401 and retries the request', async () => {
    setAccessToken('old')
    fetchMock
      .mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED' }))
      .mockResolvedValueOnce(json(200, { accessToken: 'new', user: { id: 'u', role: 'ADULT', locale: 'sk', mustChangePassword: false } }))
      .mockResolvedValueOnce(json(200, [{ id: 'a' }]))
    const res = await api<{ id: string }[]>('GET', '/accounts')
    expect(res).toEqual([{ id: 'a' }])
    const retry = fetchMock.mock.calls[2]![1] as RequestInit
    expect((retry.headers as Record<string, string>).Authorization).toBe('Bearer new')
  })

  it('lets fetch set the multipart boundary, including on session refresh', async () => {
    const form = new FormData()
    form.append('image', new File(['photo'], 'receipt.png', { type: 'image/png' }))
    fetchMock
      .mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED' }))
      .mockResolvedValueOnce(json(200, { accessToken: 'new', user: { id: 'u' } }))
      .mockResolvedValueOnce(json(201, { status: 'PROCESSED' }))

    await expect(api('POST', '/receipts/image', form)).resolves.toEqual({ status: 'PROCESSED' })
    for (const index of [0, 2]) {
      const init = fetchMock.mock.calls[index]?.[1]
      expect(init?.body).toBe(form)
      expect(new Headers(init?.headers).has('Content-Type')).toBe(false)
    }
  })

  it('shares one refresh between parallel 401s', async () => {
    setAccessToken('old')
    fetchMock.mockImplementation((url) => {
      const u = String(url)
      if (u.endsWith('/auth/refresh')) return Promise.resolve(json(200, { accessToken: 'new', user: { id: 'u', role: 'ADULT', locale: 'sk', mustChangePassword: false } }))
      const authorised = fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/auth/refresh'))
      return Promise.resolve(authorised ? json(200, []) : json(401, { error: 'UNAUTHENTICATED' }))
    })
    await Promise.all([api('GET', '/accounts'), api('GET', '/categories')])
    const refreshes = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/auth/refresh'))
    expect(refreshes).toHaveLength(1)
  })

  it('calls the session-lost handler when the refresh fails', async () => {
    const lost = vi.fn<() => void>()
    setSessionLostHandler(lost)
    fetchMock.mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED' })).mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED' }))
    await expect(api('GET', '/accounts')).rejects.toBeInstanceOf(ApiError)
    expect(lost).toHaveBeenCalledOnce()
  })

  it('does not try to refresh after a failed login', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED' }))
    await expect(login('a@b.c', 'bad')).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('exposes the retry delay of a rate limit and handles 204', async () => {
    fetchMock.mockResolvedValueOnce(json(429, { error: 'RATE_LIMITED', retryAfterSeconds: 42 }))
    await expect(api('GET', '/x')).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 42 })
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(api('DELETE', '/x')).resolves.toBeUndefined()
  })

  it('returns null from refreshSession when the network fails', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    await expect(refreshSession()).resolves.toBeNull()
  })

  it('distinguishes ok, unauthenticated (401/403), and offline (network/503) in refreshSessionStatus', async () => {
    const { refreshSessionStatus } = await import('../client')
    fetchMock.mockResolvedValueOnce(json(200, { accessToken: 't1', user: { id: 'u', role: 'ADULT', locale: 'sk', mustChangePassword: false } }))
    await expect(refreshSessionStatus()).resolves.toMatchObject({ status: 'ok' })

    fetchMock.mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED' }))
    await expect(refreshSessionStatus()).resolves.toEqual({ status: 'unauthenticated' })

    fetchMock.mockResolvedValueOnce(json(503, { error: 'UNAVAILABLE' }))
    await expect(refreshSessionStatus()).resolves.toEqual({ status: 'offline' })

    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    await expect(refreshSessionStatus()).resolves.toEqual({ status: 'offline' })
  })

  it('does not call session-lost handler when refresh fails due to offline error', async () => {
    const lost = vi.fn<() => void>()
    setSessionLostHandler(lost)
    fetchMock
      .mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED' }))
      .mockRejectedValueOnce(new TypeError('offline'))
    await expect(api('GET', '/accounts')).rejects.toBeInstanceOf(TypeError)
    expect(lost).not.toHaveBeenCalled()
  })
})
