import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { AiCheckSnapshot } from '@/api/types'
import type { SocketConnectionState } from '@/composables/useAiCheckSocket'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const connectMock = vi.fn<() => void>()
const snapshotRef = ref<AiCheckSnapshot | null>(null)
const connectionStateRef = ref<SocketConnectionState>('disconnected')

vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))
vi.mock('@/composables/useAiCheckSocket', () => ({
  useAiCheckSocket: () => ({
    connectionState: connectionStateRef,
    snapshot: snapshotRef,
    connect: connectMock,
    disconnect: vi.fn<() => void>(),
  }),
}))

import MappingView from '../MappingView.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

function suggestionItem(id: string, merchantName: string, receiptId: string, rawName = 'KEČUP JEMNÝ 500G') {
  return {
    id,
    type: 'AI_SUGGESTION',
    status: 'OPEN',
    entityType: 'RECEIPT_ITEM',
    entityId: `line-${id}`,
    payload: { productName: 'Kečup', variant: { name: 'Jemný 500g', sizeAmount: '0.5', sizeUnit: 'KG' }, confidence: 0.94 },
    context: {
      name: rawName,
      receiptId,
      originalReceiptId: null,
      merchantId: `m-${merchantName}`,
      merchantName,
      occurredOn: '2026-12-07',
      totalAmount: '12.50',
      lineQuantity: '1',
      lineUnit: 'PIECE',
      lineTotalPrice: '1.99',
      normalizedGroupKey: 'kecup jemny',
      suggestedProductName: 'Kečup',
      suggestedVariantName: 'Jemný 500g',
      suggestedCategoryNameSk: 'Potraviny',
      suggestedCategoryNameEn: 'Groceries',
      suggestedConfidence: 0.94,
    },
    createdAt: '2026-12-07T10:00:00.000Z',
  }
}

describe('MappingView workspace', () => {
  beforeEach(() => {
    apiMock.mockReset()
    connectMock.mockReset()
    snapshotRef.value = null
    connectionStateRef.value = 'disconnected'
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('groups identical suggestions across receipts in By Product mode and approves them together with bulk-resolve', async () => {
    const itemA = suggestionItem('ai-1', 'Tesco', 'rec-1')
    const itemB = suggestionItem('ai-2', 'Lidl', 'rec-2')
    const manualItem = {
      ...suggestionItem('man-1', 'dm drogerie', 'rec-3', 'DM BIO KAPSICKA'),
      type: 'UNKNOWN_PRODUCT',
      payload: null,
      context: {
        name: 'DM BIO KAPSICKA',
        receiptId: 'rec-3',
        originalReceiptId: null,
        merchantId: 'm-dm',
        merchantName: 'dm drogerie',
        occurredOn: '2026-12-07',
        totalAmount: '8.20',
        lineQuantity: '1',
        lineUnit: 'PIECE',
        lineTotalPrice: '1.49',
        normalizedGroupKey: 'dm bio kapsicka',
        suggestedProductName: null,
        suggestedVariantName: null,
        suggestedCategoryNameSk: null,
        suggestedCategoryNameEn: null,
        suggestedConfidence: null,
      },
    }

    const mockInitialLoad = () => {
      apiMock
        .mockResolvedValueOnce({
          items: [itemA, itemB],
          counts: { AI_SUGGESTION: 2, UNKNOWN_PRODUCT: 1 },
          total: 2,
          page: 1,
          pageSize: 100,
          totalPages: 1,
          aiReady: true,
        })
        .mockResolvedValueOnce({
          items: [manualItem],
          counts: { AI_SUGGESTION: 2, UNKNOWN_PRODUCT: 1 },
          total: 1,
          page: 1,
          pageSize: 100,
          totalPages: 1,
          aiReady: true,
        })
        .mockResolvedValueOnce([
          {
            id: 'rule-1',
            merchantId: null,
            normalizedName: 'mlieko 1 l',
            productId: 'p-1',
            productVariantId: null,
            source: 'AI',
            updatedAt: '2026-12-07T09:00:00.000Z',
            merchant: null,
            product: { id: 'p-1', name: 'Mlieko', brand: null, category: { id: 'c-1', nameSk: 'Mlieko', nameEn: 'Milk' } },
            productVariant: null,
          },
        ])
    }
    mockInitialLoad()

    const wrapper = mount(MappingView, {
      global: {
        plugins: [i18n],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('AI Ready (2)')
    expect(wrapper.text()).toContain('Needs Manual Match (1)')
    expect(wrapper.text()).toContain('Recently Mapped & Rules (1)')
    expect(wrapper.text()).toContain('Tesco, Lidl')
    expect(wrapper.text()).toContain('2 receipts')

    // Switch to Focus cards ("Tinder-style") and approve all in group via bulk-resolve
    const focusBtn = wrapper.findAll('button').find((b) => b.text().includes('Focus cards'))!
    await focusBtn.trigger('click')
    expect(wrapper.text()).toContain('Item 1 of 1')
    expect(wrapper.text()).toContain('General product')
    expect(wrapper.text()).toContain('Kečup')
    expect(wrapper.text()).toContain('94%')

    apiMock.mockResolvedValueOnce([
      { id: 'ai-1', success: true },
      { id: 'ai-2', success: true },
    ])
    mockInitialLoad()
    const approveGroupBtn = wrapper.findAll('button').find((b) => b.text().includes('Approve (2)'))!
    await approveGroupBtn.trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('POST', '/inbox/bulk-resolve', { ids: ['ai-1', 'ai-2'] })

    // Switch to By Receipt grouping and List view
    const listBtn = wrapper.findAll('button').find((b) => b.text().includes('List'))!
    await listBtn.trigger('click')
    const receiptGroupBtn = wrapper.findAll('button').find((b) => b.text().includes('By receipt'))!
    await receiptGroupBtn.trigger('click')
    expect(wrapper.findAll('.mapping-group-row')).toHaveLength(2)

    // Switch to Recently Mapped & Rules tab and delete a learned rule
    const rulesTab = wrapper.findAll('button[role="tab"]').find((b) => b.text().includes('Recently Mapped & Rules'))!
    await rulesTab.trigger('click')
    expect(wrapper.text()).toContain('mlieko 1 l')

    apiMock.mockResolvedValueOnce({ success: true })
    mockInitialLoad()
    const delBtn = wrapper.findAll('button').find((b) => b.text().includes('Delete'))!
    await delBtn.trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('DELETE', '/item-mappings/rule-1')

    wrapper.unmount()
  })
})
