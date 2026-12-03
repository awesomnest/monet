import { computed, getCurrentScope, onScopeDispose, ref } from 'vue'
import { useOutboxStore } from '@/stores/outbox'
import { decodePhotoQr, type PhotoQrFailureReason } from '@/utils/photoQr'
import { fileProblem, outcomeOfError, toReceiptId, type UploadOutcome } from '@/utils/receipts'

export interface UploadOptions {
  /** An adult can leave the account unset for Inbox assignment. */
  accountId: string | null
  paymentInstrumentId?: string | null
  payerPersonId?: string | null
  beneficiaryId: string | null
  shoppingListId?: string | null
  child: boolean
  affectsBalance?: boolean
}

export interface UploadEntry {
  id: string
  outboxId: string | null
  label: string
  state: 'waiting' | 'working' | 'finished'
  outcome: UploadOutcome | null
  /** The error code of the server (or "network"), when there is one. */
  code: string | null
  receiptId: string | null
  /** True when the entry is persisted in the device's offline outbox. */
  queued: boolean
}

export interface PhotoDecodeAlert {
  fileName: string
  reason: PhotoQrFailureReason | 'PAYLOAD_TOO_LARGE' | 'UNSUPPORTED_IMAGE_TYPE'
}

/**
 * Code-only offline-first receipt capture composable.
 *
 * Photos are decoded on-device via the multi-pass QR worker. Only the validated 34-char receipt UID
 * (`O-<32 hex>`) is persisted to the IndexedDB outbox and sent to `POST /receipts` with an
 * `Idempotency-Key`. Unreadable photos trigger an immediate retake alert and are never stored.
 */
export function useReceiptUpload(options: () => UploadOptions) {
  const outbox = useOutboxStore()
  const finished = ref<UploadEntry[]>([])
  const decoding = ref(0)
  const photoAlert = ref<PhotoDecodeAlert | null>(null)
  const notice = ref<'alreadyQueued' | null>(null)
  let photoChain: Promise<void> = Promise.resolve()

  const unsubscribe = outbox.onSynced((event) => {
    finished.value = [
      ...finished.value,
      {
        id: `done-${event.outboxId}`,
        outboxId: null,
        label: event.label,
        state: 'finished',
        outcome: event.outcome,
        code: null,
        receiptId: event.receiptId,
        queued: false,
      },
    ]
  })
  if (getCurrentScope()) onScopeDispose(unsubscribe)

  const entries = computed<UploadEntry[]>(() => {
    const pending: UploadEntry[] = outbox.items.map((item) => ({
      id: item.id,
      outboxId: item.id,
      label: item.label,
      state: item.status === 'syncing' ? 'working' : item.status === 'failed' ? 'finished' : 'waiting',
      outcome: item.status === 'failed' ? outcomeOfError(item.lastError ?? 'ERROR') : null,
      code: item.lastError,
      receiptId: null,
      queued: true,
    }))
    return [...pending, ...finished.value]
  })

  async function queueUid(uid: string, snapshot: UploadOptions): Promise<void> {
    const res = await outbox.enqueue(uid, snapshot)
    if (res?.duplicate) {
      notice.value = 'alreadyQueued'
    }
  }

  function addFiles(files: File[]): void {
    const snapshot = { ...options() }
    notice.value = null
    for (const file of files) {
      const problem = fileProblem(file)
      if (problem) {
        photoAlert.value = {
          fileName: file.name,
          reason: problem as 'PAYLOAD_TOO_LARGE' | 'UNSUPPORTED_IMAGE_TYPE',
        }
        continue
      }
      decoding.value++
      const runFile = async () => {
        try {
          const decoded = await decodePhotoQr(file)
          if (decoded.ok) {
            photoAlert.value = null
            await queueUid(decoded.uid, snapshot)
          } else {
            photoAlert.value = { fileName: file.name, reason: decoded.reason }
          }
        } finally {
          decoding.value = Math.max(0, decoding.value - 1)
        }
      }
      photoChain = photoChain.then(runFile, runFile).catch(() => undefined)
    }
  }

  /** Returns false when the text is not a receipt code (nothing is queued or sent then). */
  function addCode(text: string): boolean {
    const uid = toReceiptId(text)
    if (!uid) return false
    photoAlert.value = null
    notice.value = null
    const snapshot = { ...options() }
    void queueUid(uid, snapshot)
    return true
  }

  function retry(entry: UploadEntry): void {
    if (entry.outboxId) void outbox.retryItem(entry.outboxId)
  }

  function removePending(entry: UploadEntry): void {
    if (entry.outboxId) void outbox.removeItem(entry.outboxId)
  }

  function clearFinished(): void {
    finished.value = []
    notice.value = null
  }

  function dismissPhotoAlert(): void {
    photoAlert.value = null
  }

  return {
    entries,
    decoding,
    photoAlert,
    notice,
    addFiles,
    addCode,
    retry,
    removePending,
    clearFinished,
    dismissPhotoAlert,
  }
}
