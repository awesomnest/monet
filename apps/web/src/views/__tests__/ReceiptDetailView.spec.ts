import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { Receipt } from '@/api/types'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const pushMock = vi.fn<(to: unknown) => Promise<void>>()

vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'rcpt-1' }, query: {} }),
  useRouter: () => ({ push: pushMock }),
}))

import ReceiptDetailView from '../ReceiptDetailView.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const sampleReceipt: Receipt = {
  id: 'rcpt-1',
  status: 'PROCESSED',
  failureReason: null,
  duplicateOfReceiptId: null,
  accountId: 'acc-1',
  merchantId: 'm1',
  merchantName: 'Tesco',
  locationId: null,
  location: null,
  occurredOn: '2026-11-26',
  issuedAt: '2026-11-26T14:30:00.000Z',
  totalAmount: '7.50',
  currency: 'EUR',
  receiptType: 'PD',
  affectsBalance: true,
  reviewReasons: [],
  transactionId: null,
  beneficiaryId: null,
  paymentInstrumentId: null,
  payerPersonId: null,
  createdAt: '2026-11-26T14:31:00.000Z',
  updatedAt: '2026-11-26T14:35:00.000Z',
  items: [
    {
      id: 'item-1',
      position: 0,
      rawName: 'MASLO 250G',
      quantity: '1',
      totalPrice: '10.00',
      reviewedTotalPrice: null,
      netTotalPrice: '7.50',
      allocatedDiscountTotal: '2.50',
      unitPrice: '10.0000',
      vatRate: '10.00',
      normalizedUnit: 'KG',
      normalizedUnitPrice: '30.0000',
      itemType: 'K',
      kind: 'ITEM',
      productId: null,
      productName: null,
      productVariantId: null,
      variantName: null,
      mappingSource: null,
      beneficiaryId: null,
      eventId: null,
      eventName: null,
      tags: [],
      discountAllocations: [],
      receivedDiscounts: [],
      updatedAt: '2026-11-26T14:35:00.000Z',
    },
    {
      id: 'disc-1',
      position: 1,
      rawName: 'Clubcard zľava',
      quantity: '1',
      totalPrice: '-2.50',
      reviewedTotalPrice: null,
      netTotalPrice: '-2.50',
      allocatedOutTotal: '2.50',
      unitPrice: '-2.5000',
      vatRate: '10.00',
      normalizedUnit: null,
      normalizedUnitPrice: null,
      itemType: 'Z',
      kind: 'DISCOUNT',
      productId: null,
      productName: null,
      productVariantId: null,
      variantName: null,
      mappingSource: null,
      beneficiaryId: null,
      eventId: null,
      eventName: null,
      tags: [],
      discountAllocations: [{ id: 'al-1', targetItemId: 'item-1', amount: '2.50', source: 'AUTO_PROPORTIONAL' }],
      receivedDiscounts: [],
      updatedAt: '2026-11-26T14:35:00.000Z',
    },
  ],
}

describe('ReceiptDetailView', () => {
  beforeEach(() => {
    apiMock.mockReset()
    pushMock.mockReset()
  })

  it('loads receipt detail, renders items and Clubcard discount line', async () => {
    apiMock.mockImplementation((_method: unknown, path: unknown) => {
      if (path === '/receipts/rcpt-1') return Promise.resolve(sampleReceipt)
      if (path === '/accounts') return Promise.resolve([])
      if (path === '/persons/names') return Promise.resolve([])
      return Promise.resolve([])
    })

    const wrapper = mount(ReceiptDetailView, {
      global: {
        plugins: [i18n],
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          ReceiptPayment: { template: '<div />' },
          ReceiptClassificationPanel: { template: '<div />' },
          ReceiptDiscountDialog: { template: '<div data-test="discount-dialog" />' },
          ReceiptStatus: { template: '<span />' },
          UiDialog: { template: '<div v-if="modelValue"><slot /></div>', props: ['modelValue'] },
          UiMultiPicker: { template: '<select />' },
          UiPicker: { template: '<select />' },
        },
      },
    })
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('GET', '/receipts/rcpt-1')
    expect(wrapper.text()).toContain('Tesco')
    expect(wrapper.text()).toContain('MASLO 250G')
    expect(wrapper.text()).toContain('Clubcard zľava')
  })

  it('prompts to add a missed item to an event shopping list as PURCHASED after assigning an event', async () => {
    apiMock.mockImplementation((method: unknown, path: unknown) => {
      if (method === 'GET' && path === '/receipts/rcpt-1') return Promise.resolve(sampleReceipt)
      if (method === 'GET' && String(path).startsWith('/accounts')) {
        return Promise.resolve([
          { id: 'acc-1', name: 'Main Bank', type: 'BANK', currency: 'EUR', access: 'WRITE', archived: false },
        ])
      }
      if (method === 'GET' && path === '/persons/names') return Promise.resolve([])
      if (method === 'GET' && path === '/events/options') return Promise.resolve([{ id: 'ev-xmas', name: 'Vianoce 2026' }])
      if (method === 'GET' && path === '/tags') return Promise.resolve([])
      if (method === 'PUT' && path === '/receipt-items/item-1') {
        return Promise.resolve({
          id: 'item-1',
          shoppingListSuggestion: {
            eventId: 'ev-xmas',
            eventName: 'Vianoce 2026',
            isRecurring: true,
            lists: [{ id: 'list-xmas', name: 'Vianoce 2026 nákup', status: 'ACTIVE' }],
            suggestedItem: {
              productId: 'prod-hera',
              productVariantId: null,
              customName: null,
              label: 'Hera 250g',
              quantity: '2',
              unit: 'PIECE',
              purchasedReceiptItemId: 'item-1',
            },
          },
        })
      }
      if (method === 'POST' && path === '/shopping-lists/list-xmas/items') {
        return Promise.resolve({ id: 'sli-1', listId: 'list-xmas', label: 'Hera 250g', status: 'PURCHASED' })
      }
      return Promise.resolve([])
    })

    const wrapper = mount(ReceiptDetailView, {
      global: {
        plugins: [i18n],
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          ReceiptPayment: { template: '<div />' },
          ReceiptClassificationPanel: { template: '<div />' },
          ReceiptDiscountDialog: { template: '<div />' },
          ReceiptStatus: { template: '<span />' },
          UiDialog: { template: '<div v-if="modelValue"><slot /></div>', props: ['modelValue', 'title', 'busy'] },
          UiMultiPicker: { template: '<div />', props: ['modelValue', 'items', 'label'] },
          UiPicker: {
            template: '<select data-test="event-picker" :value="modelValue ?? \'\'" @change="$emit(\'update:modelValue\', ($event.target).value || null)"><option value="" /><option v-for="i in items" :key="i.value" :value="i.value">{{ i.title }}</option></select>',
            props: ['modelValue', 'items', 'label'],
            emits: ['update:modelValue'],
          },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })
    await flushPromises()

    // Open event assignment dialog for the first item
    const editButtons = wrapper.findAll(`button[aria-label="${en.events.assignment}"]`)
    await editButtons[0]!.trigger('click')
    await flushPromises()

    await wrapper.get('[data-test="event-picker"]').setValue('ev-xmas')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    await flushPromises()

    // Popup dialog should appear with Hera 250g and Vianoce 2026
    const suggestionForm = wrapper.get('[data-test="shopping-suggestion-form"]')
    expect(suggestionForm.text()).toContain('Hera 250g')
    expect(suggestionForm.text()).toContain('Vianoce 2026')

    await suggestionForm.trigger('submit.prevent')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('POST', '/shopping-lists/list-xmas/items', {
      productId: 'prod-hera',
      productVariantId: null,
      customName: null,
      quantity: '2',
      unit: 'PIECE',
      status: 'PURCHASED',
      purchasedReceiptItemId: 'item-1',
    })
    expect(wrapper.find('[data-test="shopping-suggestion-form"]').exists()).toBe(false)
  })

  it('creates a new shopping list for a recurring event without lists and adds the suggested item', async () => {
    apiMock.mockImplementation((method: unknown, path: unknown) => {
      if (method === 'GET' && path === '/receipts/rcpt-1') return Promise.resolve(sampleReceipt)
      if (method === 'GET' && String(path).startsWith('/accounts')) {
        return Promise.resolve([
          { id: 'acc-1', name: 'Main Bank', type: 'BANK', currency: 'EUR', access: 'WRITE', archived: false },
        ])
      }
      if (method === 'GET' && path === '/persons/names') return Promise.resolve([])
      if (method === 'GET' && path === '/events/options') return Promise.resolve([{ id: 'ev-easter', name: 'Veľká noc 2026' }])
      if (method === 'GET' && path === '/tags') return Promise.resolve([])
      if (method === 'PUT' && path === '/receipt-items/item-1') {
        return Promise.resolve({
          id: 'item-1',
          shoppingListSuggestion: {
            eventId: 'ev-easter',
            eventName: 'Veľká noc 2026',
            isRecurring: true,
            lists: [],
            suggestedItem: {
              productId: null,
              productVariantId: null,
              customName: 'MASLO 250G',
              label: 'MASLO 250G',
              quantity: '1',
              unit: null,
              purchasedReceiptItemId: 'item-1',
            },
          },
        })
      }
      if (method === 'POST' && path === '/shopping-lists') {
        return Promise.resolve({ id: 'list-new', name: 'Veľká noc 2026' })
      }
      if (method === 'POST' && path === '/shopping-lists/list-new/items') {
        return Promise.resolve({ id: 'sli-2', listId: 'list-new', label: 'MASLO 250G', status: 'PURCHASED' })
      }
      return Promise.resolve([])
    })

    const wrapper = mount(ReceiptDetailView, {
      global: {
        plugins: [i18n],
        stubs: {
          RouterLink: { template: '<a><slot /></a>' },
          ReceiptPayment: { template: '<div />' },
          ReceiptClassificationPanel: { template: '<div />' },
          ReceiptDiscountDialog: { template: '<div />' },
          ReceiptStatus: { template: '<span />' },
          UiDialog: { template: '<div v-if="modelValue"><slot /></div>', props: ['modelValue', 'title', 'busy'] },
          UiMultiPicker: { template: '<div />', props: ['modelValue', 'items', 'label'] },
          UiPicker: {
            template: '<select data-test="event-picker" :value="modelValue ?? \'\'" @change="$emit(\'update:modelValue\', ($event.target).value || null)"><option value="" /><option v-for="i in items" :key="i.value" :value="i.value">{{ i.title }}</option></select>',
            props: ['modelValue', 'items', 'label'],
            emits: ['update:modelValue'],
          },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })
    await flushPromises()

    await wrapper.findAll(`button[aria-label="${en.events.assignment}"]`)[0]!.trigger('click')
    await flushPromises()
    await wrapper.get('[data-test="event-picker"]').setValue('ev-easter')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    await flushPromises()

    const suggestionForm = wrapper.get('[data-test="shopping-suggestion-form"]')
    expect(suggestionForm.text()).toContain(en.receipts.detail.shoppingPrompt.createAction)
    await suggestionForm.trigger('submit.prevent')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('POST', '/shopping-lists', {
      name: 'Veľká noc 2026',
      eventId: 'ev-easter',
    })
    expect(apiMock).toHaveBeenCalledWith('POST', '/shopping-lists/list-new/items', {
      productId: null,
      productVariantId: null,
      customName: 'MASLO 250G',
      quantity: '1',
      unit: null,
      status: 'PURCHASED',
      purchasedReceiptItemId: 'item-1',
    })
  })
})
