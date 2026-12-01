const SPLASH_ID = 'monet-boot-splash'
const FADE_FALLBACK_MS = 260

/**
 * Smoothly dismisses and removes the pre-mount launch splash rendered in index.html.
 * Safe to call repeatedly or in test environments where the element is absent.
 */
export function dismissBootSplash(): void {
  if (typeof document === 'undefined') return
  const el = document.getElementById(SPLASH_ID)
  if (!el || el.classList.contains('is-hidden')) return

  el.classList.add('is-hidden')
  el.setAttribute('aria-hidden', 'true')

  const remove = (): void => {
    el.remove()
  }

  const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reduced) {
    remove()
    return
  }

  const timer = setTimeout(remove, FADE_FALLBACK_MS)
  el.addEventListener(
    'transitionend',
    () => {
      clearTimeout(timer)
      remove()
    },
    { once: true },
  )
}
