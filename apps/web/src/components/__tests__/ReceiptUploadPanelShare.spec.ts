import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import ReceiptUploadPanel from '@/components/ReceiptUploadPanel.vue'
import en from '@/i18n/en'
import sk from '@/i18n/sk'
import { useAuthStore } from '@/stores/auth'

const { api, addFiles, addCode, consumeSharedReceipt } = vi.hoisted(() => ({
  api: vi.fn<(method: string, path: string) => Promise<unknown>>(),
  addFiles: vi.fn<(files: File[]) => void>(),
  addCode: vi.fn<(raw: string) => boolean>(() => true),
  consumeSharedReceipt: vi.fn<() => Promise<{ files: File[]; text: string }>>(),
}))

vi.mock('@/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/client')>(),
  api,
}))

vi.mock('@/api/paymentInstruments', () => ({
  listPaymentInstruments: vi.fn<() => Promise<unknown[]>>(async () => []),
}))

vi.mock('@/utils/shareTarget', () => ({
  consumeSharedReceipt,
}))

vi.mock('@/composables/useReceiptUpload', async () => {
  const { ref } = await import('vue')
  return {
    useReceiptUpload: () => ({
      entries: ref([]),
      decoding: ref(false),
      photoAlert: ref(null),
      notice: ref(''),
      addFiles,
      addCode,
      retry: vi.fn<() => void>(),
      removePending: vi.fn<() => void>(),
      clearFinished: vi.fn<() => void>(),
      dismissPhotoAlert: vi.fn<() => void>(),
    }),
  }
})

function mountPanel(options: { shared?: boolean; offlineMode?: boolean } = {}) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore()
  auth.user = { id: 'u1', role: 'ADULT', locale: 'en', mustChangePassword: false }
  auth.offlineMode = Boolean(options.offlineMode)
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en, sk } })
  return mount(ReceiptUploadPanel, {
    props: { shared: options.shared ?? true },
    global: {
      plugins: [pinia, i18n],
      stubs: { RouterLink: true },
    },
  })
}

describe('ReceiptUploadPanel Web Share Target integration', () => {
  beforeEach(() => {
    api.mockResolvedValue([])
    addFiles.mockReset()
    addCode.mockReset().mockReturnValue(true)
    consumeSharedReceipt.mockReset()
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('feeds shared receipt files into addFiles and emits sharedConsumed online', async () => {
    const photo = new File(['abc'], 'shared.jpg', { type: 'image/jpeg' })
    consumeSharedReceipt.mockResolvedValue({ files: [photo], text: '' })

    const wrapper = mountPanel({ shared: true, offlineMode: false })
    try {
      await flushPromises()
      expect(consumeSharedReceipt).toHaveBeenCalledTimes(1)
      expect(addFiles).toHaveBeenCalledWith([photo])
      expect(wrapper.emitted('sharedConsumed')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('also processes shared receipt photos when launched in offline mode', async () => {
    const photo = new File(['abc'], 'offline-shared.jpg', { type: 'image/jpeg' })
    consumeSharedReceipt.mockResolvedValue({ files: [photo], text: '' })

    const wrapper = mountPanel({ shared: true, offlineMode: true })
    try {
      await flushPromises()
      expect(consumeSharedReceipt).toHaveBeenCalledTimes(1)
      expect(addFiles).toHaveBeenCalledWith([photo])
      expect(wrapper.emitted('sharedConsumed')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('submits shared QR text directly via addCode when no image file was shared', async () => {
    consumeSharedReceipt.mockResolvedValue({ files: [], text: 'O-1234567890ABCDEF1234567890ABCDEF' })

    const wrapper = mountPanel({ shared: true, offlineMode: false })
    try {
      await flushPromises()
      expect(addCode).toHaveBeenCalledWith('O-1234567890ABCDEF1234567890ABCDEF')
      expect(addFiles).not.toHaveBeenCalled()
      expect(wrapper.emitted('sharedConsumed')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })
})
