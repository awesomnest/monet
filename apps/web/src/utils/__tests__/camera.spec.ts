import { describe, expect, it } from 'vitest'
import { cameraAvailable, cameraProblemOf } from '../camera'

describe('cameraAvailable', () => {
  it('needs a secure page and getUserMedia', () => {
    expect(cameraAvailable({ isSecureContext: false, mediaDevices: { getUserMedia: () => {} } })).toBe('insecure')
    expect(cameraAvailable({ isSecureContext: true })).toBe('unsupported')
    expect(cameraAvailable({ isSecureContext: true, mediaDevices: {} })).toBe('unsupported')
    expect(cameraAvailable({ isSecureContext: true, mediaDevices: { getUserMedia: () => {} } })).toBeNull()
  })
})

describe('cameraProblemOf', () => {
  it('tells a refused permission from a missing camera and from other failures', () => {
    expect(cameraProblemOf({ name: 'NotAllowedError' })).toBe('denied')
    expect(cameraProblemOf({ name: 'NotFoundError' })).toBe('unsupported')
    expect(cameraProblemOf({ name: 'NotReadableError' })).toBe('failed')
    expect(cameraProblemOf(undefined)).toBe('failed')
  })
})
