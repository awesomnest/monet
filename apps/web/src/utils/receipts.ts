import type { UploadReply } from '@/api/types'

/** Same limit as the server (plan EPIC-004, "Rules"). Checked here only to save a pointless upload. */
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024

const IMAGE_NAME = /\.(jpe?g|png|heic|heif)$/i
const IMAGE_TYPE = /^image\/(jpeg|png|heic|heif)$/i
const RECEIPT_ID = /^O-[0-9A-F]{32}$/

/**
 * Returns the receipt identifier for typed or scanned text, or null. Same rule as the server
 * (`extractReceiptUid`): a leading `UID:` label is allowed, the case does not matter.
 */
export function toReceiptId(text: string): string | null {
  const candidate = text.trim().replace(/^UID:\s*/i, '').toUpperCase()
  return RECEIPT_ID.test(candidate) ? candidate : null
}

/** Error codes in the same form as the server's, so they use the same texts. */
export function fileProblem(file: { name: string; type: string; size: number }): string | null {
  if (file.size > MAX_UPLOAD_BYTES) return 'PAYLOAD_TOO_LARGE'
  // Some phones send HEIC with an empty type, so the name counts too. The server checks the real content.
  if (!IMAGE_TYPE.test(file.type) && !IMAGE_NAME.test(file.name)) return 'UNSUPPORTED_IMAGE_TYPE'
  return null
}

export type UploadOutcome = 'done' | 'review' | 'duplicate' | 'unreadable' | 'retry' | 'error'

const UNREADABLE = new Set(['QR_NOT_FOUND', 'NOT_A_RECEIPT_QR', 'QR_INVALID', 'IMAGE_CORRUPT'])

/** How a finished upload is shown to the user. */
export function outcomeOfReply(reply: UploadReply): UploadOutcome {
  switch (reply.status) {
    case 'PROCESSED':
      return 'done'
    case 'NEEDS_REVIEW':
      return 'review'
    case 'DUPLICATE':
      return 'duplicate'
    case 'FAILED':
      // The code was read and saved. eKasa could not be asked now, so it can be tried again later.
      return 'retry'
    default:
      return 'error'
  }
}

export function outcomeOfError(code: string): UploadOutcome {
  return UNREADABLE.has(code) ? 'unreadable' : 'error'
}

/** Receipt-level reasons the server saves, shown as chips. Unknown ones are shown as they are. */
export const knownReviewReasons = ['UNSUPPORTED_RECEIPT_TYPE', 'UNKNOWN_ITEM_TYPE', 'TOTAL_MISMATCH']
