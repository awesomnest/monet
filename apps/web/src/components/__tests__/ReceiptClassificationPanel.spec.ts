import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import ReceiptClassificationPanel from '../ReceiptClassificationPanel.vue'

const { api } = vi.hoisted(() => ({ api: vi.fn<(method: string, path: string) => Promise<unknown>>() }))
vi.mock('@/api/client', async (importOriginal) => ({ ...await importOriginal<typeof import('@/api/client')>(), api }))

it('leaves manually entered search text in place when the first AI suggestion arrives', async () => {
  let finishPreview!: (value: unknown) => void
  const preview = new Promise((resolve) => { finishPreview = resolve })
  api.mockImplementation((_method, path) => path.startsWith('/receipt-items/') ? preview : Promise.resolve([]))
  const wrapper = mount(ReceiptClassificationPanel, {
    props: { itemId: 'line' },
    global: {
      plugins: [createPinia(), createI18n({ legacy: false, locale: 'en', messages: { en } })],
      stubs: { UiDialog: { template: '<section><slot /></section>' } },
    },
  })

  try {
    const search = wrapper.get<HTMLInputElement>('input[type="search"]')
    await search.setValue('Manual selection')
    finishPreview({
      revision: 'initial', rawName: 'Printed item', shop: 'Shop', quantity: '1', unit: null,
      productId: null, variantId: null, lines: [], aiEnabled: true,
      suggestion: { id: 'suggestion', productName: 'Suggested item', confidence: 0.92 },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Suggested item')
    expect(search.element.value).toBe('Manual selection')
  } finally {
    wrapper.unmount()
  }
})

it('shows suggested variant and indicates when an unmapped category will be created on approval', async () => {
  api.mockImplementation((_method, path) => path.startsWith('/receipt-items/')
    ? Promise.resolve({
      revision: 'rev-1', rawName: 'Maslo 250g', shop: 'TESCO', quantity: '1', unit: null,
      productId: null, variantId: null, lines: [], aiEnabled: true,
      suggestion: {
        id: 'sug-1',
        productName: 'Maslo',
        categoryName: 'Mliečne výrobky',
        categoryNameSk: 'Mliečne výrobky',
        categoryNameEn: 'Dairy',
        variant: { name: '250 g', sizeAmount: '0.25', sizeUnit: 'KG' },
        confidence: 0.94,
      },
    })
    : Promise.resolve([]))

  const wrapper = mount(ReceiptClassificationPanel, {
    props: { itemId: 'line' },
    global: {
      plugins: [createPinia(), createI18n({ legacy: false, locale: 'en', messages: { en } })],
      stubs: { UiDialog: { template: '<section><slot /></section>' } },
    },
  })

  try {
    await flushPromises()
    expect(wrapper.text()).toContain('Suggested variant: 250 g')
    expect(wrapper.text()).toContain('Suggested new category Dairy (created on approval)')
  } finally {
    wrapper.unmount()
  }
})

it('pre-fills and submits an inline new variant when editing a suggestion or classifying manually', async () => {
  api.mockImplementation((method, path) => {
    if (method === 'GET' && path.startsWith('/receipt-items/')) {
      return Promise.resolve({
        revision: 'rev-1', rawName: 'KRALOVSKY SYR 250G', shop: 'Lidl', quantity: '1', unit: null,
        productId: null, variantId: null, lines: [{ id: 'line', name: 'KRALOVSKY SYR 250G', shop: 'Lidl', date: '2026-12-03', booked: false, open: true }], aiEnabled: true,
        suggestion: {
          id: 'sug-1',
          productName: 'Syr',
          categoryId: 'cat-cheese',
          categoryName: 'Syry',
          variant: { name: 'Kráľovský syr 250 g', sizeAmount: '0.25', sizeUnit: 'KG' },
          confidence: 0.93,
        },
      })
    }
    if (method === 'GET' && path === '/categories') {
      return Promise.resolve([{ id: 'cat-cheese', nameSk: 'Syry', nameEn: 'Cheese', parentId: null, deletedAt: null, updatedAt: '2026-01-01T00:00:00Z' }])
    }
    if (method === 'GET' && path.startsWith('/products')) {
      return Promise.resolve({ items: [] })
    }
    return Promise.resolve({ updated: 1 })
  })

  const wrapper = mount(ReceiptClassificationPanel, {
    props: { itemId: 'line' },
    global: {
      plugins: [createPinia(), createI18n({ legacy: false, locale: 'en', messages: { en } })],
      stubs: { UiDialog: { template: '<section><slot /></section>' } },
    },
  })

  try {
    await flushPromises()
    const editBtn = wrapper.findAll('button').find((button) => button.text().includes('Edit suggestion'))!
    await editBtn.trigger('click')
    await flushPromises()

    const saveBtn = wrapper.findAll('button').find((button) => button.text().includes('Save'))!
    await saveBtn.trigger('submit')
    await flushPromises()

    expect(api).toHaveBeenCalledWith('POST', '/receipt-items/line/classification', {
      newProductName: 'Syr',
      categoryId: 'cat-cheese',
      newVariant: { name: 'Kráľovský syr 250 g', sizeAmount: '0.25', sizeUnit: 'KG' },
      revision: 'rev-1',
      scope: 'SHOP',
      history: false,
    })
  } finally {
    wrapper.unmount()
  }
})
