import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import CategoriesPanel from '../CategoriesPanel.vue'

const { api } = vi.hoisted(() => ({ api: vi.fn<(...args: unknown[]) => Promise<unknown>>() }))
vi.mock('@/api/client', async (importOriginal) => ({ ...await importOriginal<typeof import('@/api/client')>(), api }))

it('loads category merge preview and merges source category into selected target', async () => {
  const categories = [
    { id: 'cat-1', nameSk: 'Stará', nameEn: 'Old', parentId: null, deletedAt: null, updatedAt: '2026-12-01T00:00:00Z' },
    { id: 'cat-2', nameSk: 'Syry', nameEn: 'Cheese', parentId: null, deletedAt: null, updatedAt: '2026-12-01T00:00:00Z' },
  ]
  api.mockImplementation((method, path) => {
    if (method === 'GET' && path === '/categories') return Promise.resolve(categories)
    if (method === 'GET' && path === '/categories/cat-1/merge-preview') {
      return Promise.resolve({ productCount: 3, transactionCount: 2, childCount: 1 })
    }
    if (method === 'POST' && path === '/categories/cat-1/merge') return Promise.resolve({ success: true })
    return Promise.resolve(null)
  })

  const wrapper = mount(CategoriesPanel, {
    global: {
      plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } })],
      stubs: {
        UiDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue"><slot /></section>' },
        UiPicker: {
          props: ['modelValue', 'items', 'label'],
          emits: ['update:modelValue'],
          template: '<select data-test="merge-target" :value="modelValue ?? \'\'" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="i in items" :key="i.value" :value="i.value">{{ i.title }}</option></select>',
        },
      },
    },
  })

  try {
    await flushPromises()
    const mergeBtn = wrapper.find('button[aria-label="Merge category Old"]')
    await mergeBtn.trigger('click')
    await flushPromises()

    await wrapper.get('[data-test="merge-target"]').setValue('cat-2')
    await flushPromises()
    expect(wrapper.text()).toContain('Items to move: 3 products, 2 transactions, 1 subcategories')

    const confirmBtn = wrapper.findAll('button').find((button) => button.text().includes('Merge categories'))!
    await confirmBtn.trigger('click')
    await flushPromises()

    expect(api).toHaveBeenCalledWith('POST', '/categories/cat-1/merge', { targetCategoryId: 'cat-2' })
    expect(wrapper.text()).toContain('Merged into Cheese.')
  } finally {
    wrapper.unmount()
  }
})
