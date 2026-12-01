import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api, login as apiLogin, refreshSessionStatus, setAccessToken, type SessionUser } from '@/api/client'
import { setLocale, type Locale } from '@/i18n'
import { clearCaptureMetadata, clearSessionHint, readSessionHint, saveSessionHint } from '@/utils/captureCache'

export const useAuthStore = defineStore('auth', () => {
  const user = ref<SessionUser | null>(null)
  const ready = ref(false)
  const offlineMode = ref(false)

  const isAdmin = computed(() => user.value?.role === 'ADMIN')
  /** ADMIN and ADULT may handle money (decision 14). CHILD has no access yet. */
  const canUseMoney = computed(() => user.value?.role === 'ADMIN' || user.value?.role === 'ADULT')

  function applyUser(u: SessionUser): void {
    user.value = u
    const saved = localStorage.getItem('monet.locale')
    const preferred = saved === 'en' || saved === 'sk' ? saved : u.locale
    if (preferred === 'sk' || preferred === 'en') setLocale(preferred as Locale)
  }

  /** On page load: renew via the httpOnly refresh cookie, or enter Offline Capture Mode if a non-secret session hint exists. */
  async function init(): Promise<void> {
    if (ready.value) return
    const result = await refreshSessionStatus()
    if (result.status === 'ok') {
      offlineMode.value = false
      applyUser(result.session.user)
      saveSessionHint(result.session.user)
    } else if (result.status === 'offline') {
      const hint = readSessionHint()
      if (hint) {
        offlineMode.value = true
        applyUser({ id: hint.userId, role: hint.role, locale: hint.locale, mustChangePassword: false })
      }
    } else {
      clearSessionHint()
      clearCaptureMetadata()
      offlineMode.value = false
    }
    ready.value = true
  }

  /** Attempts to re-establish an online session from Offline Capture Mode or after connectivity returns. */
  async function reconnect(): Promise<'ok' | 'unauthenticated' | 'offline'> {
    const result = await refreshSessionStatus()
    if (result.status === 'ok') {
      offlineMode.value = false
      applyUser(result.session.user)
      saveSessionHint(result.session.user)
      return 'ok'
    }
    if (result.status === 'unauthenticated') {
      clear()
      return 'unauthenticated'
    }
    if (user.value) offlineMode.value = true
    return 'offline'
  }

  async function login(email: string, password: string): Promise<void> {
    const session = await apiLogin(email, password)
    offlineMode.value = false
    applyUser(session.user)
    saveSessionHint(session.user)
    ready.value = true
  }

  /** Drops local session state and non-secret cached metadata. Pending IndexedDB receipts are kept for re-login. */
  function clear(): void {
    const previousId = user.value?.id
    setAccessToken(null)
    user.value = null
    offlineMode.value = false
    clearSessionHint()
    clearCaptureMetadata(previousId)
  }

  async function logout(): Promise<void> {
    try {
      await api('POST', '/auth/logout')
    } finally {
      clear()
    }
  }

  async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await api('POST', '/auth/password', { currentPassword, newPassword })
    // The server revoked every session: the user signs in again with the new password.
    clear()
  }

  return { user, ready, offlineMode, isAdmin, canUseMoney, init, reconnect, login, logout, changePassword, clear }
})
