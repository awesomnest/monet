import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import ReceiptUploadPanel from '@/components/ReceiptUploadPanel.vue'
import en from '@/i18n/en'
import { useAuthStore } from '@/stores/auth'

const { api, listPaymentInstruments, addCode } = vi.hoisted(() => ({
  api: vi.fn<(method: string, path: string) => Promise<unknown>>(),
  listPaymentInstruments: vi.fn<() => Promise<unknown[]>>(),
  addCode: vi.fn<(raw: string) => boolean>(() => true),
}))

vi.mock('@/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/client')>(),
  api,
}))

vi.mock('@/api/paymentInstruments', () => ({
  listPaymentInstruments,
}))

vi.mock('@/utils/shareTarget', () => ({
  consumeSharedReceipt: vi.fn<() => Promise<{ files: File[]; text: string }>>(async () => ({ files: [], text: '' })),
}))

vi.mock('@/composables/useReceiptUpload', async () => {
  const { ref } = await import('vue')
  return {
    useReceiptUpload: () => ({
      entries: ref([]),
      decoding: ref(0),
      photoAlert: ref(null),
      notice: ref(null),
      addFiles: vi.fn<() => void>(),
      addCode,
      retry: vi.fn<() => void>(),
      removePending: vi.fn<() => void>(),
      clearFinished: vi.fn<() => void>(),
      dismissPhotoAlert: vi.fn<() => void>(),
    }),
  }
})

describe('ReceiptUploadPanel post-scan follow-up & saved quick presets', () => {
  beforeEach(() => {
    localStorage.clear()
    addCode.mockReset().mockReturnValue(true)
    api.mockImplementation(async (_method, path) => {
      if (path === '/persons/names') {
        return [{ id: 'p-1', name: 'Eva' }, { id: 'p-2', name: 'Adam' }]
      }
      if (path.startsWith('/accounts')) {
        return [
          { id: 'acc-1', name: 'Common Bank', type: 'BANK', currency: 'EUR', defaultAffectsBalance: true },
          { id: 'acc-2', name: 'Cash Wallet', type: 'CASH', currency: 'EUR', defaultAffectsBalance: true },
        ]
      }
      return []
    })
    listPaymentInstruments.mockResolvedValue([
      {
        id: 'card-1',
        accountId: 'acc-1',
        label: 'Eva Card',
        kind: 'DEBIT_CARD',
        holderPersonIds: ['p-1'],
        archivedAt: null,
      },
    ])
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens scanner on camera=1, shows 2-step follow-up after scan, saves quick preset, and supports Save & scan another', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const auth = useAuthStore()
    auth.user = { id: 'u-scan', role: 'ADULT', locale: 'en', mustChangePassword: false }
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

    const wrapper = mount(ReceiptUploadPanel, {
      props: { camera: true },
      global: {
        plugins: [pinia, i18n],
        stubs: {
          RouterLink: true,
          QrScanner: {
            template: '<div data-testid="scanner"><button type="button" data-testid="emit-qr" @click="$emit(\'code\', \'O-1234567890ABCDEF1234567890ABCDEF\')">Emit</button></div>',
          },
        },
      },
    })

    try {
      await flushPromises()
      expect(wrapper.find('[data-testid="scanner"]').exists()).toBe(true)

      await wrapper.get('[data-testid="emit-qr"]').trigger('click')
      await flushPromises()

      // Must pause at post-scan follow-up rather than immediately uploading
      expect(addCode).not.toHaveBeenCalled()
      expect(wrapper.find('.scan-followup').exists()).toBe(true)
      expect(wrapper.text()).toContain('O-1234567890ABCDEF1234567890ABCDEF')

      // Pick card chip and beneficiary chip, then save as preset
      const cardBtn = wrapper.findAll('.scan-followup button').find((b) => b.text().trim() === 'Eva Card')!
      await cardBtn.trigger('click')
      const adamBtn = wrapper.findAll('.scan-followup button').filter((b) => b.text().trim() === 'Adam')[1]!
      await adamBtn.trigger('click')

      const savePresetBtn = wrapper.findAll('.scan-followup button').find((b) => b.text().includes('Save as quick preset'))!
      await savePresetBtn.trigger('click')
      expect(wrapper.text()).toContain('Eva Card · Eva · Adam')

      // Save & scan another queues the code and re-opens the scanner
      const saveNextBtn = wrapper.findAll('.scan-followup button').find((b) => b.text().includes('Save & scan another'))!
      await saveNextBtn.trigger('click')
      await flushPromises()

      expect(addCode).toHaveBeenCalledWith('O-1234567890ABCDEF1234567890ABCDEF')
      expect(wrapper.find('[data-testid="scanner"]').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })
})
