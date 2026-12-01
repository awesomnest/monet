import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dismissBootSplash } from '../bootSplash'

function mountSplash(): HTMLDivElement {
  const el = document.createElement('div')
  el.id = 'monet-boot-splash'
  document.body.appendChild(el)
  return el
}

describe('dismissBootSplash', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = ''
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('adds is-hidden and removes the splash when transitionend fires', () => {
    const el = mountSplash()
    dismissBootSplash()

    expect(el.classList.contains('is-hidden')).toBe(true)
    expect(el.getAttribute('aria-hidden')).toBe('true')
    expect(document.getElementById('monet-boot-splash')).toBe(el)

    el.dispatchEvent(new Event('transitionend'))
    expect(document.getElementById('monet-boot-splash')).toBeNull()
  })

  it('removes the splash via fallback timeout when transitionend never fires', () => {
    const el = mountSplash()
    dismissBootSplash()
    expect(document.getElementById('monet-boot-splash')).toBe(el)

    vi.advanceTimersByTime(300)
    expect(document.getElementById('monet-boot-splash')).toBeNull()
  })

  it('removes the splash immediately when prefers-reduced-motion is enabled', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    mountSplash()
    dismissBootSplash()
    expect(document.getElementById('monet-boot-splash')).toBeNull()
  })

  it('is safe when called repeatedly or when splash is missing', () => {
    expect(() => dismissBootSplash()).not.toThrow()
    const el = mountSplash()
    dismissBootSplash()
    dismissBootSplash()
    el.dispatchEvent(new Event('transitionend'))
    expect(document.getElementById('monet-boot-splash')).toBeNull()
  })
})
