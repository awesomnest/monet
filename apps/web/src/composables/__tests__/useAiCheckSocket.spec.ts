import { effectScope, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  getAccessToken: vi.fn<() => string | null>(),
  refreshSessionStatus: vi.fn<() => Promise<{ status: 'ok'; session: { accessToken: string } } | { status: 'unauthenticated' }>>(),
  api: vi.fn<() => Promise<unknown>>(),
}))

vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => mockState.api(...(args as [])),
  getAccessToken: () => mockState.getAccessToken(),
  refreshSessionStatus: () => mockState.refreshSessionStatus(),
}))

import { useAiCheckSocket } from '../useAiCheckSocket'

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readonly sent: string[] = []
  readyState = FakeWebSocket.CONNECTING
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>()

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close(code = 1000, reason = '') {
    this.readyState = FakeWebSocket.CLOSED
    this.emit('close', { code, reason })
  }

  triggerOpen() {
    this.readyState = FakeWebSocket.OPEN
    this.emit('open', {})
  }

  triggerMessage(data: unknown) {
    this.emit('message', { data: JSON.stringify(data) })
  }

  private emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
}

describe('useAiCheckSocket', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    FakeWebSocket.instances = []
    mockState.getAccessToken.mockReset().mockReturnValue('token-1')
    mockState.refreshSessionStatus.mockReset().mockResolvedValue({ status: 'ok', session: { accessToken: 'token-2' } })
    mockState.api.mockReset()
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('authenticates on connect, receives live snapshots, and reconnects after 4401 token expiry', async () => {
    const scope = effectScope()
    const composable = scope.run(() => useAiCheckSocket())!

    composable.connect()
    await Promise.resolve()
    await nextTick()

    expect(FakeWebSocket.instances).toHaveLength(1)
    const first = FakeWebSocket.instances[0]!
    expect(first.url).toMatch(/^wss?:\/\/.*\/api\/v1\/inbox\/ai-check\/ws$/)

    first.triggerOpen()
    expect(first.sent).toEqual([JSON.stringify({ type: 'auth', token: 'token-1' })])

    first.triggerMessage({ type: 'auth_ok' })
    expect(composable.connectionState.value).toBe('connected')

    first.triggerMessage({
      type: 'ai_check_snapshot',
      runId: 'run-1',
      status: 'RUNNING',
      trigger: 'MANUAL',
      startedAt: '2026-12-03T10:00:00.000Z',
      updatedAt: '2026-12-03T10:00:01.000Z',
      finishedAt: null,
      counts: { total: 3, queued: 1, processing: 1, suggested: 1, unmatched: 0, retrying: 0, rejected: 0, failed: 0 },
      lastError: null,
      recentItems: [],
    })
    expect(composable.snapshot.value?.status).toBe('RUNNING')
    expect(composable.snapshot.value?.counts.suggested).toBe(1)

    first.close(4401, 'Unauthorized')
    expect(composable.connectionState.value).toBe('reconnecting')

    await vi.advanceTimersByTimeAsync(1_000)
    await Promise.resolve()
    expect(mockState.refreshSessionStatus).toHaveBeenCalled()
    expect(FakeWebSocket.instances).toHaveLength(2)

    scope.stop()
    expect(composable.connectionState.value).toBe('disconnected')
  })
})
