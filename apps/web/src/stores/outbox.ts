import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api, ApiError } from '@/api/client'
import type { UploadReply } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { inboxChanged } from '@/utils/inboxUpdates'
import {
  clearOutboxForUser,
  enqueueOutboxReceipt,
  listOutboxReceipts,
  removeOutboxReceipt,
  updateOutboxReceipt,
  type OutboxReceiptItem,
} from '@/utils/offlineOutbox'
import { outcomeOfReply, type UploadOutcome } from '@/utils/receipts'

export interface SyncedReceiptEvent {
  outboxId: string
  label: string
  qrPayload: string
  outcome: UploadOutcome
  receiptId: string
  child: boolean
}

export interface EnqueueReceiptOptions {
  accountId: string | null
  paymentInstrumentId?: string | null
  payerPersonId?: string | null
  beneficiaryId: string | null
  shoppingListId?: string | null
  affectsBalance?: boolean
  child: boolean
}

export const useOutboxStore = defineStore('outbox', () => {
  const auth = useAuthStore()
  const items = ref<OutboxReceiptItem[]>([])
  const syncing = ref(false)
  const loadedUserId = ref<string | null>(null)
  const listeners = new Set<(event: SyncedReceiptEvent) => void>()

  let activeFlush: { id: symbol; promise: Promise<void> } | null = null
  let activeLoad: { id: symbol; userId: string; promise: Promise<void> } | null = null

  function isCurrentLoad(id: symbol): boolean {
    return activeLoad === null || activeLoad.id === id
  }

  function clearLoad(id: symbol): void {
    if (activeLoad?.id === id) activeLoad = null
  }

  function clearFlush(id: symbol): void {
    if (activeFlush?.id === id) activeFlush = null
  }

  const pendingCount = computed(() => items.value.length)
  const retryableCount = computed(() => items.value.filter((item) => item.status !== 'failed').length)
  const failedCount = computed(() => items.value.filter((item) => item.status === 'failed').length)

  function onSynced(listener: (event: SyncedReceiptEvent) => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  async function load(userId = auth.user?.id ?? null): Promise<void> {
    if (!userId) {
      activeLoad = null
      items.value = []
      loadedUserId.value = null
      return
    }
    if (activeFlush && loadedUserId.value === userId) return
    if (activeLoad?.userId === userId) return activeLoad.promise

    const id = Symbol()
    let loadFinished = false
    const promise = (async () => {
      try {
        const stored = await listOutboxReceipts(userId)
        // Reset any stale 'syncing' state left behind by an interrupted tab close.
        const normalized = stored.map((item) => (item.status === 'syncing' ? { ...item, status: 'pending' as const } : item))
        for (const item of normalized) {
          if (stored.some((orig) => orig.id === item.id && orig.status === 'syncing')) {
            await updateOutboxReceipt(item)
          }
        }
        if (!isCurrentLoad(id)) return
        items.value = normalized
        loadedUserId.value = userId
      } finally {
        loadFinished = true
        clearLoad(id)
      }
    })()

    if (!loadFinished) activeLoad = { id, userId, promise }
    return promise
  }

  async function enqueue(
    qrPayload: string,
    options: EnqueueReceiptOptions,
  ): Promise<{ item: OutboxReceiptItem; duplicate: boolean } | null> {
    const userId = auth.user?.id
    if (!userId) return null
    if (loadedUserId.value !== userId) await load(userId)

    const label = `O-…${qrPayload.slice(-6)}`
    const { item, duplicate } = await enqueueOutboxReceipt({
      userId,
      qrPayload,
      label,
      accountId: options.child ? null : options.accountId,
      paymentInstrumentId: options.child || !options.accountId ? null : (options.paymentInstrumentId ?? null),
      payerPersonId: options.child ? null : (options.payerPersonId ?? null),
      beneficiaryId: options.beneficiaryId,
      shoppingListId: options.shoppingListId ?? null,
      affectsBalance: options.child ? undefined : options.affectsBalance,
      child: options.child,
    })

    if (!duplicate) {
      items.value = [...items.value, item]
    }
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      void flush()
    }
    return { item, duplicate }
  }

  function buildBody(item: OutboxReceiptItem): Record<string, unknown> {
    return {
      qrPayload: item.qrPayload,
      ...(!item.child && item.accountId ? { accountId: item.accountId } : {}),
      ...(!item.child && item.accountId && item.paymentInstrumentId ? { paymentInstrumentId: item.paymentInstrumentId } : {}),
      ...(!item.child && item.payerPersonId ? { payerPersonId: item.payerPersonId } : {}),
      ...(item.beneficiaryId ? { beneficiaryId: item.beneficiaryId } : {}),
      ...(item.shoppingListId ? { shoppingListId: item.shoppingListId } : {}),
      ...(!item.child && item.affectsBalance !== undefined ? { affectsBalance: item.affectsBalance } : {}),
    }
  }

  function replaceItem(updated: OutboxReceiptItem): void {
    items.value = items.value.map((item) => (item.id === updated.id ? updated : item))
  }

  async function flush(): Promise<void> {
    if (activeFlush) return activeFlush.promise
    const userId = auth.user?.id
    if (!userId) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return

    const id = Symbol()
    let flushFinished = false
    const promise = (async () => {
      try {
        if (loadedUserId.value !== userId) await load(userId)
        if (!items.value.some((item) => item.status === 'pending')) return

        if (auth.offlineMode) {
          const status = await auth.reconnect()
          if (status !== 'ok') return
        }

        syncing.value = true
        // Re-read pending items sequentially so newly queued items during a flush are sent too.
        for (;;) {
          const next = items.value.find((item) => item.status === 'pending' && item.userId === userId)
          if (!next) break
          if (typeof navigator !== 'undefined' && navigator.onLine === false) break

          const working: OutboxReceiptItem = {
            ...next,
            status: 'syncing',
            attempts: next.attempts + 1,
            lastError: null,
          }
          replaceItem(working)
          await updateOutboxReceipt(working)

          try {
            const reply = await api<UploadReply>('POST', '/receipts', buildBody(working), {
              'Idempotency-Key': working.id,
            })
            await removeOutboxReceipt(working.id)
            items.value = items.value.filter((item) => item.id !== working.id)
            if (!working.child) inboxChanged()
            const event: SyncedReceiptEvent = {
              outboxId: working.id,
              label: working.label,
              qrPayload: working.qrPayload,
              outcome: outcomeOfReply(reply),
              receiptId: reply.id,
              child: working.child,
            }
            for (const listener of listeners) listener(event)
          } catch (e) {
            if (e instanceof ApiError) {
              if (e.status === 401) {
                // Session expired: revert to pending so items sync automatically after re-login.
                const pending: OutboxReceiptItem = { ...working, status: 'pending', lastError: null }
                replaceItem(pending)
                await updateOutboxReceipt(pending)
                break
              }
              if (e.status >= 500 || e.status === 429) {
                const retryLater: OutboxReceiptItem = { ...working, status: 'pending', lastError: e.code }
                replaceItem(retryLater)
                await updateOutboxReceipt(retryLater)
                break
              }
              // Permanent 4xx (e.g. archived account): mark failed and continue with remaining items.
              const failed: OutboxReceiptItem = { ...working, status: 'failed', lastError: e.code }
              replaceItem(failed)
              await updateOutboxReceipt(failed)
            } else {
              // Network/offline failure: keep pending for automatic retry on reconnect.
              const offline: OutboxReceiptItem = { ...working, status: 'pending', lastError: 'network' }
              replaceItem(offline)
              await updateOutboxReceipt(offline)
              break
            }
          }
        }
      } finally {
        flushFinished = true
        syncing.value = false
        clearFlush(id)
      }
    })()

    if (!flushFinished) activeFlush = { id, promise }
    return promise
  }

  async function retryItem(id: string): Promise<void> {
    const target = items.value.find((item) => item.id === id)
    if (!target) return
    const reset: OutboxReceiptItem = { ...target, status: 'pending', lastError: null }
    replaceItem(reset)
    await updateOutboxReceipt(reset)
    void flush()
  }

  async function removeItem(id: string): Promise<void> {
    await removeOutboxReceipt(id)
    items.value = items.value.filter((item) => item.id !== id)
  }

  async function clearCurrentUser(): Promise<void> {
    const userId = auth.user?.id ?? loadedUserId.value
    if (userId) await clearOutboxForUser(userId)
    items.value = []
  }

  return {
    items,
    syncing,
    pendingCount,
    retryableCount,
    failedCount,
    load,
    enqueue,
    flush,
    retryItem,
    removeItem,
    clearCurrentUser,
    onSynced,
  }
})
