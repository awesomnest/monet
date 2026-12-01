import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initialThemeMode, useThemeMode } from '../useThemeMode'

describe('initialThemeMode', () => {
  beforeEach(() => localStorage.clear())

  it('follows the system by default', () => {
    expect(initialThemeMode()).toBe('system')
  })

  it('restores a remembered manual choice', () => {
    localStorage.setItem('monet.theme', 'dark')
    expect(initialThemeMode()).toBe('dark')
    localStorage.setItem('monet.theme', 'light')
    expect(initialThemeMode()).toBe('light')
  })

  it('ignores unknown stored values', () => {
    localStorage.setItem('monet.theme', 'purple')
    expect(initialThemeMode()).toBe('system')
  })
})

it('keeps System and manual choices in sync with the document and browser chrome', async () => {
  localStorage.clear()
  const system = Object.assign(new EventTarget(), { matches: false })
  const removeListener = vi.spyOn(system, 'removeEventListener')
  vi.stubGlobal('matchMedia', () => system)
  const root = document.documentElement
  const meta = document.createElement('meta')
  meta.name = 'theme-color'
  const statusBar = document.createElement('meta')
  statusBar.name = 'apple-mobile-web-app-status-bar-style'
  const palette = document.createElement('style')
  palette.textContent = `:root { --monet-canvas: #f0f1f2; }
    :root[data-theme='dark'] { --monet-canvas: #17191b; }`
  document.head.append(meta, statusBar, palette)
  let apply!: ReturnType<typeof useThemeMode>['apply']
  const app = mount(defineComponent({
    setup() {
      apply = useThemeMode().apply
      return () => null
    },
  }))

  async function setSystem(dark: boolean): Promise<void> {
    system.dispatchEvent(Object.assign(new Event('change'), { matches: dark }))
    await nextTick()
  }

  function expectTheme(theme: 'light' | 'dark', color: string): void {
    expect(root.dataset.theme).toBe(theme)
    expect(meta.content).toBe(color)
    expect(statusBar.content).toBe(theme === 'dark' ? 'black-translucent' : 'default')
  }

  try {
    expectTheme('light', '#f0f1f2')
    await setSystem(true)
    expectTheme('dark', '#17191b')

    apply('light')
    await nextTick()
    await setSystem(false)
    await setSystem(true)
    expectTheme('light', '#f0f1f2')
    expect(localStorage.getItem('monet.theme')).toBe('light')

    apply('system')
    await nextTick()
    expectTheme('dark', '#17191b')
    expect(localStorage.getItem('monet.theme')).toBeNull()
  } finally {
    app.unmount()
    meta.remove()
    statusBar.remove()
    palette.remove()
    delete root.dataset.theme
    vi.unstubAllGlobals()
    localStorage.clear()
  }
  expect(removeListener).toHaveBeenCalledWith('change', expect.any(Function))
})
