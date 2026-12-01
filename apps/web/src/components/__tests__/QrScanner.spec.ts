import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import sk from '@/i18n/sk'
import QrScanner from '../QrScanner.vue'

describe('QrScanner Wake Lock', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true })
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('acquires Screen Wake Lock while scanning, re-acquires after release on resume, and releases on unmount', async () => {
    const trackStop = vi.fn<() => void>()
    const stream = {
      getTracks: () => [{ stop: trackStop }],
      getVideoTracks: () => [{ stop: trackStop, getCapabilities: () => ({ torch: false }) }],
    }
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn<() => Promise<typeof stream>>(async () => stream) },
      configurable: true,
    })

    const sentinels: Array<EventTarget & { released: boolean; release: ReturnType<typeof vi.fn<() => Promise<void>>> }> = []
    const requestWakeLock = vi.fn<(type: 'screen') => Promise<(typeof sentinels)[number]>>(async () => {
      const target = new EventTarget()
      const sentinel = Object.assign(target, {
        released: false,
        release: vi.fn<() => Promise<void>>(async () => {
          sentinel.released = true
        }),
      })
      sentinels.push(sentinel)
      return sentinel
    })
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: requestWakeLock },
      configurable: true,
    })

    vi.stubGlobal('BarcodeDetector', class {
      async detect() { return [] }
    })

    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en, sk } })
    const wrapper = mount(QrScanner, { global: { plugins: [i18n] } })
    await flushPromises()

    expect(requestWakeLock).toHaveBeenCalledTimes(1)
    expect(requestWakeLock).toHaveBeenCalledWith('screen')

    // Simulate OS dropping Wake Lock when tab hides, then returning to foreground
    sentinels[0]!.released = true
    sentinels[0]!.dispatchEvent(new Event('release'))
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(requestWakeLock).toHaveBeenCalledTimes(2)

    wrapper.unmount()
    expect(sentinels[1]!.release).toHaveBeenCalledTimes(1)
    expect(trackStop).toHaveBeenCalled()
  })
})
