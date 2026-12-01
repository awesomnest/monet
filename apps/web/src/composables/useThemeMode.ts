import { onScopeDispose, readonly, ref, watchEffect } from 'vue'

export type ThemeMode = 'system' | 'light' | 'dark'
const STORAGE_KEY = 'monet.theme'
const DARK_SCHEME = '(prefers-color-scheme: dark)'

export function initialThemeMode(): ThemeMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // The OS preference works without device storage.
  }
  return 'system'
}

/** Keep document tokens, browser chrome on the same theme. */
export function useThemeMode() {
  const root = document.documentElement
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  const statusBar = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]')
  const system = window.matchMedia(DARK_SCHEME)
  const prefersDark = ref(system.matches)
  const mode = ref<ThemeMode>(initialThemeMode())

  function syncSystem(event: MediaQueryListEvent): void {
    prefersDark.value = event.matches
  }

  system.addEventListener('change', syncSystem)
  onScopeDispose(() => system.removeEventListener('change', syncSystem))

  watchEffect(() => {
    const resolved = mode.value === 'system' ? (prefersDark.value ? 'dark' : 'light') : mode.value
    root.dataset.theme = resolved
    if (themeColor) {
      themeColor.content = getComputedStyle(root).getPropertyValue('--monet-canvas').trim()
    }
    if (statusBar) {
      statusBar.content = resolved === 'dark' ? 'black-translucent' : 'default'
    }
  })

  function apply(next: ThemeMode): void {
    mode.value = next
    try {
      if (next === 'system') localStorage.removeItem(STORAGE_KEY)
      else localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // The choice still applies for this visit.
    }
  }

  return { mode: readonly(mode), apply }
}
