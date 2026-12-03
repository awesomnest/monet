/**
 * Thin fetch wrapper. The access token lives in memory only (never localStorage), the refresh
 * token is an httpOnly cookie the browser sends by itself (plan section 21).
 */

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly retryAfterSeconds?: number,
    public readonly details?: Record<string, unknown>,
  ) {
    super(code)
  }
}

export interface SessionUser {
  id: string
  role: 'ADMIN' | 'ADULT' | 'CHILD'
  locale: string
  mustChangePassword: boolean
  /** True for the one-time bootstrap session (env credentials, no DB user). */
  bootstrap?: true
}

interface SessionResponse {
  accessToken: string
  user: SessionUser
}

export type RefreshResult =
  | { status: 'ok'; session: SessionResponse }
  | { status: 'unauthenticated' }
  | { status: 'offline' }

const BASE = '/api/v1'

let accessToken: string | null = null
let refreshing: Promise<RefreshResult> | null = null
let onSessionLost: () => void = () => {}

export const getAccessToken = (): string | null => accessToken

export const setAccessToken = (token: string | null): void => {
  accessToken = token
}

/** Called when the session cannot be renewed, so the app can send the user to the login screen. */
export const setSessionLostHandler = (handler: () => void): void => {
  onSessionLost = handler
}

async function parseError(res: Response): Promise<ApiError> {
  let code = res.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'ERROR'
  let retry: number | undefined
  let details: Record<string, unknown> | undefined
  try {
    const body = (await res.json()) as Record<string, unknown>
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      details = body
      if (typeof body.error === 'string') code = body.error
      if (typeof body.retryAfterSeconds === 'number') retry = body.retryAfterSeconds
    }
  } catch {
    // Non-JSON body: keep the generic code.
  }
  return new ApiError(res.status, code, retry, details)
}

async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const h: Record<string, string> = { Accept: 'application/json', ...headers }
  // FormData sets its own multipart Content-Type (with the boundary), so it must not be set here.
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData
  if (body !== undefined && !isForm) h['Content-Type'] = 'application/json'
  if (accessToken) h.Authorization = `Bearer ${accessToken}`
  return fetch(`${BASE}${path}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  })
}

/**
 * One refresh at a time: parallel 401s share the same attempt (the server rotates the token on use).
 * Distinguishes an explicit auth rejection (401/403) from a network or gateway outage so the PWA
 * can enter Offline Capture Mode without clearing the user's session hint.
 */
export function refreshSessionStatus(): Promise<RefreshResult> {
  refreshing ??= (async (): Promise<RefreshResult> => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', headers: { Accept: 'application/json' } })
      if (res.ok) {
        const session = (await res.json()) as SessionResponse & { bootstrap?: boolean }
        if (session.bootstrap) {
          session.user.bootstrap = true
        }
        accessToken = session.accessToken
        return { status: 'ok', session }
      }
      if (res.status === 401 || res.status === 403) {
        return { status: 'unauthenticated' }
      }
      return { status: 'offline' }
    } catch {
      return { status: 'offline' }
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

export async function refreshSession(): Promise<SessionResponse | null> {
  const result = await refreshSessionStatus()
  return result.status === 'ok' ? result.session : null
}

type ApiMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

async function apiResponse(
  method: ApiMethod,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<Response> {
  let res = await send(method, path, body, headers)
  if (res.status === 401 && !path.startsWith('/auth/')) {
    const result = await refreshSessionStatus()
    if (result.status === 'unauthenticated') {
      accessToken = null
      onSessionLost()
      throw await parseError(res)
    }
    if (result.status === 'offline') {
      throw new TypeError('offline')
    }
    res = await send(method, path, body, headers)
  }
  if (!res.ok) throw await parseError(res)
  return res
}

export async function api<T = void>(
  method: ApiMethod,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  const res = await apiResponse(method, path, body, headers)
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export async function apiDownload(path: string, accept = 'application/octet-stream'): Promise<Blob> {
  const response = await apiResponse('GET', path, undefined, { Accept: accept })
  return response.blob()
}

export function apiCsv(path: string): Promise<Blob> {
  return apiDownload(path, 'text/csv')
}

export async function login(email: string, password: string): Promise<SessionResponse> {
  const res = await send('POST', '/auth/login', { email, password })
  if (!res.ok) throw await parseError(res)
  const session = (await res.json()) as SessionResponse & { bootstrap?: boolean }
      if (session.bootstrap) {
        session.user.bootstrap = true
      }
  accessToken = session.accessToken
  return session
}
