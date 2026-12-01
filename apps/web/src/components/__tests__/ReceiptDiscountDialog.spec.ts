import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { Receipt, ReceiptItem } from '@/api/types'
import ReceiptDiscountDialog from '../ReceiptDiscountDialog.vue'

const apiMock = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: [string, string, unknown?]) => apiMock(...args),
}))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

function makeItem(partial: Partial<ReceiptItem> & { id: string; rawName: string; kind: 'ITEM' | 'DISCOUNT'; totalPrice: string }): ReceiptItem {
  return {
    position: 1,
    quantity: '1.000',
    reviewedTotalPrice: null,
    unitPrice: null,
    vatRate: '20.00',
    normalizedUnit: null,
    normalizedUnitPrice: null,
    productId: null,
    productName: null,
    productVariantId: null,
    variantName: null,
    mappingSource: null,
    beneficiaryId: null,
    eventId: null,
    eventName: null,
    tags: [],
    updatedAt: '2026-04-12T10:00:00.000Z',
    ...partial,
  }
}

describe('ReceiptDiscountDialog', () => {
  it('submits proportional split across checked items', async () => {
    const butter = makeItem({ id: 'item-1', rawName: 'Maslo 250g', kind: 'ITEM', totalPrice: '3.49' })
    const coffee = makeItem({ id: 'item-2', rawName: 'Kava 250g', kind: 'ITEM', totalPrice: '6.99' })
    const discount = makeItem({
      id: 'disc-1',
      rawName: 'Clubcard zľava',
      kind: 'DISCOUNT',
      totalPrice: '-3.20',
      unallocatedDiscountTotal: '3.20',
      discountAllocations: [],
    })
    const receipt = {
      id: 'rcpt-1',
      status: 'PROCESSED',
      currency: 'EUR',
      totalAmount: '7.28',
      items: [butter, coffee, discount],
    } as unknown as Receipt

    apiMock.mockResolvedValueOnce(receipt)

    const wrapper = mount(ReceiptDiscountDialog, {
      props: { receipt, discountItem: discount },
      global: {
        plugins: [i18n],
        stubs: {
          UiDialog: { template: '<div><slot /></div>' },
        },
      },
    })

    const splitBtn = wrapper.findAll('button').find((b) => b.text().includes('Split proportionally'))
    expect(splitBtn).toBeTruthy()
    await splitBtn!.trigger('click')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith(
      'POST',
      '/receipts/rcpt-1/discounts/disc-1/allocate-proportional',
      { targetItemIds: ['item-1', 'item-2'] },
    )
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })
})
