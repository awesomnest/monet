/** Why the camera could not be used, as a key under `receipts.upload.camera`. */
export type CameraProblem = 'insecure' | 'denied' | 'unsupported' | 'failed'

/** The camera needs a secure page (https, or localhost) and a browser that has `getUserMedia`. */
export function cameraAvailable(env: { isSecureContext?: boolean; mediaDevices?: { getUserMedia?: unknown } }): CameraProblem | null {
  if (!env.isSecureContext) return 'insecure'
  if (typeof env.mediaDevices?.getUserMedia !== 'function') return 'unsupported'
  return null
}

/** Maps the error of `getUserMedia` to a problem the user can act on. */
export function cameraProblemOf(e: unknown): CameraProblem {
  const name = e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotSupportedError') return 'unsupported'
  return 'failed'
}
