/**
 * Code-only persistent offline receipt outbox backed by IndexedDB (with in-memory fallback when
 * IndexedDB is unavailable, such as private browsing or minimal test environments).
 *
 * Only validated eKasa receipt UIDs (O-<32 hex>) and payment selector UUIDs are stored — never
 * receipt photos or EXIF data.
 */

export type OutboxItemStatus = 'pending' | 'syncing' | 'failed'

export interface OutboxReceiptItem {
  /** Client-generated UUID, also sent as the `Idempotency-Key` header. */
  id: string
  userId: string
  qrPayload: string
  label: string
  accountId: string | null
  paymentInstrumentId: string | null
  payerPersonId: string | null
  beneficiaryId: string | null
  shoppingListId?: string | null
  affectsBalance?: boolean
  child: boolean
  createdAt: string
  status: OutboxItemStatus
  attempts: number
  lastError: string | null
}

export type NewOutboxReceiptInput = Omit<OutboxReceiptItem, 'id' | 'createdAt' | 'status' | 'attempts' | 'lastError'> & {
  id?: string
}

const DB_NAME = 'monet-outbox'
const DB_VERSION = 1
const STORE = 'receipts'
const BY_USER = 'byUser'

let memoryFallback: Map<string, OutboxReceiptItem> | null = null
let persistenceRequested = false

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && memoryFallback === null
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' })
        store.createIndex(BY_USER, 'userId', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'))
  })
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | Promise<T>): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const store = tx.objectStore(STORE)
    let result: T
    let settled = false
    tx.oncomplete = () => {
      db.close()
      if (!settled) resolve(result)
    }
    tx.onerror = () => {
      db.close()
      if (!settled) {
        settled = true
        reject(tx.error ?? new Error('IndexedDB transaction failed'))
      }
    }
    tx.onabort = () => {
      db.close()
      if (!settled) {
        settled = true
        reject(tx.error ?? new Error('IndexedDB transaction aborted'))
      }
    }
    try {
      const out = run(store)
      if (out instanceof Promise) {
        out
          .then((value) => {
            result = value
          })
          .catch((err) => {
            settled = true
            tx.abort()
            reject(err)
          })
      } else {
        out.onsuccess = () => {
          result = out.result
        }
        out.onerror = () => {
          settled = true
          reject(out.error ?? new Error('IndexedDB request failed'))
        }
      }
    } catch (err) {
      settled = true
      db.close()
      reject(err)
    }
  })
}

function requestPersistentStorage(): void {
  if (persistenceRequested) return
  persistenceRequested = true
  try {
    void navigator.storage?.persist?.().catch(() => undefined)
  } catch {
    // Ignore unsupported storage persistence.
  }
}

function getMemoryStore(): Map<string, OutboxReceiptItem> {
  memoryFallback ??= new Map()
  return memoryFallback
}

export async function listOutboxReceipts(userId: string): Promise<OutboxReceiptItem[]> {
  if (!hasIndexedDb()) {
    return [...getMemoryStore().values()]
      .filter((item) => item.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
  try {
    const items = await withStore<OutboxReceiptItem[]>('readonly', (store) => store.index(BY_USER).getAll(userId))
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  } catch {
    return [...getMemoryStore().values()]
      .filter((item) => item.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
}

export async function enqueueOutboxReceipt(
  input: NewOutboxReceiptInput,
): Promise<{ item: OutboxReceiptItem; duplicate: boolean }> {
  const existing = await listOutboxReceipts(input.userId)
  const same = existing.find((item) => item.qrPayload === input.qrPayload)
  if (same) return { item: same, duplicate: true }

  const item: OutboxReceiptItem = {
    ...input,
    id: input.id ?? makeId(),
    createdAt: new Date().toISOString(),
    status: 'pending',
    attempts: 0,
    lastError: null,
  }
  requestPersistentStorage()

  if (!hasIndexedDb()) {
    getMemoryStore().set(item.id, item)
    return { item, duplicate: false }
  }
  try {
    await withStore('readwrite', (store) => store.put(item))
  } catch {
    getMemoryStore().set(item.id, item)
  }
  return { item, duplicate: false }
}

export async function updateOutboxReceipt(item: OutboxReceiptItem): Promise<void> {
  if (!hasIndexedDb()) {
    getMemoryStore().set(item.id, { ...item })
    return
  }
  try {
    await withStore('readwrite', (store) => store.put({ ...item }))
  } catch {
    getMemoryStore().set(item.id, { ...item })
  }
}

export async function removeOutboxReceipt(id: string): Promise<void> {
  if (!hasIndexedDb()) {
    getMemoryStore().delete(id)
    return
  }
  try {
    await withStore('readwrite', (store) => store.delete(id))
  } catch {
    getMemoryStore().delete(id)
  }
}

export async function clearOutboxForUser(userId: string): Promise<void> {
  const items = await listOutboxReceipts(userId)
  if (!hasIndexedDb()) {
    for (const item of items) getMemoryStore().delete(item.id)
    return
  }
  try {
    await withStore<void>('readwrite', (store) => {
      for (const item of items) store.delete(item.id)
      return Promise.resolve()
    })
  } catch {
    for (const item of items) getMemoryStore().delete(item.id)
  }
}

/** Exposed for unit tests to reset in-memory fallback between cases. */
export function resetOutboxMemoryFallback(): void {
  memoryFallback = null
  persistenceRequested = false
}
