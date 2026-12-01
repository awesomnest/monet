import type { SessionUser } from '@/api/client'
import type { PaymentInstrument } from '@/api/paymentInstruments'
import type { Account, PersonName } from '@/api/types'

const SESSION_HINT_KEY = 'monet.sessionHint'
const CAPTURE_META_PREFIX = 'monet.captureMeta.'

export interface SessionHint {
  userId: string
  role: SessionUser['role']
  locale: string
  lastOnlineAt: string
}

export interface CachedCaptureAccount {
  id: string
  name: string
  defaultAffectsBalance: boolean
}

export interface CachedCaptureCard {
  id: string
  accountId: string
  label: string
  holderPersonIds: string[]
}

export interface CaptureMetadataCache {
  accounts: CachedCaptureAccount[]
  cards: CachedCaptureCard[]
  persons: PersonName[]
  updatedAt: string
}

export function readSessionHint(): SessionHint | null {
  try {
    const raw = localStorage.getItem(SESSION_HINT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SessionHint>
    if (
      typeof parsed.userId === 'string' &&
      (parsed.role === 'ADMIN' || parsed.role === 'ADULT' || parsed.role === 'CHILD') &&
      typeof parsed.locale === 'string'
    ) {
      return {
        userId: parsed.userId,
        role: parsed.role,
        locale: parsed.locale,
        lastOnlineAt: typeof parsed.lastOnlineAt === 'string' ? parsed.lastOnlineAt : '',
      }
    }
    return null
  } catch {
    return null
  }
}

export function saveSessionHint(user: SessionUser): void {
  if (user.bootstrap || user.mustChangePassword) return
  try {
    const hint: SessionHint = {
      userId: user.id,
      role: user.role,
      locale: user.locale,
      lastOnlineAt: new Date().toISOString(),
    }
    localStorage.setItem(SESSION_HINT_KEY, JSON.stringify(hint))
  } catch {
    // Ignore storage errors in private browsing.
  }
}

export function clearSessionHint(): void {
  try {
    localStorage.removeItem(SESSION_HINT_KEY)
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Stores only non-secret capture selector labels and IDs (no balances, tokens, or transactions).
 * CHILD accounts cache person names only.
 */
export function saveCaptureMetadata(
  userId: string,
  child: boolean,
  data: { accounts: Account[]; cards: PaymentInstrument[]; persons: PersonName[] },
): void {
  try {
    const payload: CaptureMetadataCache = {
      accounts: child
        ? []
        : data.accounts.map(({ id, name, defaultAffectsBalance }) => ({
            id,
            name,
            defaultAffectsBalance: defaultAffectsBalance ?? true,
          })),
      cards: child
        ? []
        : data.cards
            .filter((card) => !card.archivedAt)
            .map(({ id, accountId, label, holderPersonIds }) => ({ id, accountId, label, holderPersonIds })),
      persons: data.persons.map(({ id, name }) => ({ id, name })),
      updatedAt: new Date().toISOString(),
    }
    localStorage.setItem(`${CAPTURE_META_PREFIX}${userId}`, JSON.stringify(payload))
  } catch {
    // Ignore storage errors.
  }
}

export function readCaptureMetadata(userId: string): CaptureMetadataCache | null {
  try {
    const raw = localStorage.getItem(`${CAPTURE_META_PREFIX}${userId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CaptureMetadataCache>
    if (!Array.isArray(parsed.accounts) || !Array.isArray(parsed.cards) || !Array.isArray(parsed.persons)) {
      return null
    }
    return {
      accounts: parsed.accounts,
      cards: parsed.cards,
      persons: parsed.persons,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    }
  } catch {
    return null
  }
}

export function clearCaptureMetadata(userId?: string): void {
  try {
    if (userId) {
      localStorage.removeItem(`${CAPTURE_META_PREFIX}${userId}`)
      return
    }
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(CAPTURE_META_PREFIX)) keys.push(k)
    }
    for (const k of keys) localStorage.removeItem(k)
  } catch {
    // Ignore storage errors.
  }
}
