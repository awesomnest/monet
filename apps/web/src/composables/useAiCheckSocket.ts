import { getCurrentScope, onScopeDispose, ref } from 'vue'
import { api, getAccessToken, refreshSessionStatus } from '@/api/client'
import type { AiCheckSnapshot } from '@/api/types'

export type SocketConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting'

const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000]

function socketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}/api/v1/inbox/ai-check/ws`
}

export function useAiCheckSocket() {
  const connectionState = ref<SocketConnectionState>('disconnected')
  const snapshot = ref<AiCheckSnapshot | null>(null)
  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let attempt = 0
  let active = false
  let connectGeneration = 0

  async function resolveToken(forceRefresh = false): Promise<string | null> {
    if (!forceRefresh) {
      const existing = getAccessToken()
      if (existing) return existing
    }
    const refreshed = await refreshSessionStatus()
    return refreshed.status === 'ok' ? (getAccessToken() ?? refreshed.session.accessToken) : null
  }

  async function refreshStatusFallback(): Promise<void> {
    try {
      const status = await api<AiCheckSnapshot>('GET', '/inbox/ai-check/status')
      if (active && status) snapshot.value = status
    } catch {
      // Ignore fallback polling failures when disconnected.
    }
  }

  function scheduleReconnect(forceRefresh = false): void {
    if (!active || reconnectTimer) return
    const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!
    attempt++
    connectionState.value = 'reconnecting'
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      void openSocket(forceRefresh)
    }, delay)
  }

  async function openSocket(forceRefresh = false): Promise<void> {
    if (!active || typeof WebSocket === 'undefined') return
    const generation = ++connectGeneration
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return
    }
    connectionState.value = attempt > 0 ? 'reconnecting' : 'connecting'
    const token = await resolveToken(forceRefresh)
    if (!active || generation !== connectGeneration) return
    if (!token) {
      connectionState.value = 'disconnected'
      return
    }

    const ws = new WebSocket(socketUrl())
    socket = ws

    ws.addEventListener('open', () => {
      if (!active || socket !== ws) {
        ws.close()
        return
      }
      ws.send(JSON.stringify({ type: 'auth', token }))
    })

    ws.addEventListener('message', (event) => {
      if (socket !== ws || typeof event.data !== 'string') return
      let parsed: unknown
      try {
        parsed = JSON.parse(event.data)
      } catch {
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      const msg = parsed as Record<string, unknown>
      if (msg.type === 'auth_ok') {
        attempt = 0
        connectionState.value = 'connected'
        return
      }
      if (msg.type === 'ai_check_snapshot') {
        const { type: _type, ...rest } = msg
        snapshot.value = rest as unknown as AiCheckSnapshot
      }
    })

    ws.addEventListener('close', (event) => {
      if (socket !== ws) return
      socket = null
      if (!active) {
        connectionState.value = 'disconnected'
        return
      }
      if (event.code === 4401 && !forceRefresh) {
        scheduleReconnect(true)
        return
      }
      scheduleReconnect(false)
    })

    ws.addEventListener('error', () => {
      // Close handler transitions connection state and triggers reconnect.
    })
  }

  function connect(): void {
    if (active) {
      if (typeof WebSocket !== 'undefined' && !socket && !reconnectTimer) {
        void openSocket(false)
      }
      return
    }
    active = true
    attempt = 0
    if (typeof WebSocket === 'undefined') {
      void refreshStatusFallback()
      return
    }
    void openSocket(false)
  }

  function disconnect(): void {
    active = false
    connectGeneration++
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
    attempt = 0
    if (socket) {
      const closing = socket
      socket = null
      closing.close()
    }
    connectionState.value = 'disconnected'
  }

  if (getCurrentScope()) {
    onScopeDispose(disconnect)
  }

  return {
    connectionState,
    snapshot,
    connect,
    disconnect,
    refreshStatus: refreshStatusFallback,
  }
}
