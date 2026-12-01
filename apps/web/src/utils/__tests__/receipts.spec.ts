import { describe, expect, it } from 'vitest'
import { fileProblem, MAX_UPLOAD_BYTES, outcomeOfError, outcomeOfReply, toReceiptId } from '../receipts'

const UID = 'O-0123456789ABCDEF0123456789ABCDEF'

describe('toReceiptId', () => {
  it('accepts the identifier, the printed UID: label and lower case', () => {
    expect(toReceiptId(UID)).toBe(UID)
    expect(toReceiptId(`UID:${UID}`)).toBe(UID)
    expect(toReceiptId(`  uid: ${UID.toLowerCase()}  `)).toBe(UID)
  })

  it('rejects everything else, so other QR codes are never sent', () => {
    expect(toReceiptId('https://example.com')).toBeNull()
    expect(toReceiptId('O-1234')).toBeNull()
    expect(toReceiptId(`${UID}X`)).toBeNull()
    expect(toReceiptId('')).toBeNull()
  })
})

describe('fileProblem', () => {
  const file = (name: string, type: string, size = 1000) => ({ name, type, size })

  it('accepts JPEG, PNG and HEIC, also with an empty type', () => {
    expect(fileProblem(file('a.jpg', 'image/jpeg'))).toBeNull()
    expect(fileProblem(file('a.png', 'image/png'))).toBeNull()
    expect(fileProblem(file('IMG_1.HEIC', ''))).toBeNull()
    expect(fileProblem(file('a.heif', 'image/heif'))).toBeNull()
  })

  it('rejects other files and files over 15 MB', () => {
    expect(fileProblem(file('a.pdf', 'application/pdf'))).toBe('UNSUPPORTED_IMAGE_TYPE')
    expect(fileProblem(file('a.svg', 'image/svg+xml'))).toBe('UNSUPPORTED_IMAGE_TYPE')
    expect(fileProblem(file('a.jpg', 'image/jpeg', MAX_UPLOAD_BYTES + 1))).toBe('PAYLOAD_TOO_LARGE')
    expect(fileProblem(file('a.jpg', 'image/jpeg', MAX_UPLOAD_BYTES))).toBeNull()
  })
})

describe('upload outcomes', () => {
  it('maps the receipt status of a reply', () => {
    const reply = (status: string) => ({ id: 'x', status: status as 'PROCESSED', failureReason: null })
    expect(outcomeOfReply(reply('PROCESSED'))).toBe('done')
    expect(outcomeOfReply(reply('NEEDS_REVIEW'))).toBe('review')
    expect(outcomeOfReply(reply('DUPLICATE'))).toBe('duplicate')
    expect(outcomeOfReply(reply('FAILED'))).toBe('retry')
    expect(outcomeOfReply(reply('NEW'))).toBe('error')
  })

  it('treats a missing or wrong QR code as unreadable and anything else as an error', () => {
    for (const code of ['QR_NOT_FOUND', 'NOT_A_RECEIPT_QR', 'QR_INVALID', 'IMAGE_CORRUPT']) expect(outcomeOfError(code)).toBe('unreadable')
    for (const code of ['UNSUPPORTED_IMAGE_TYPE', 'PAYLOAD_TOO_LARGE', 'network', 'FORBIDDEN']) expect(outcomeOfError(code)).toBe('error')
  })
})
