import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { Tag } from '@/api/types'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import TagsView from '../TagsView.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

describe('TagsView', () => {
  beforeEach(() => apiMock.mockReset())

  it('lists tags, creates a new tag, renames with updatedAt, and deletes a tag', async () => {
    const initial: Tag[] = [
      { id: 't1', name: 'Vacation', updatedAt: '2026-11-27T10:00:00.000Z' },
    ]
    apiMock.mockImplementation((method: unknown, path: unknown) => {
      if (method === 'GET' && path === '/tags') return Promise.resolve(initial)
      if (method === 'POST' && path === '/tags') return Promise.resolve({ id: 't2', name: 'Gifts', updatedAt: '2026-11-27T10:01:00.000Z' })
      if (method === 'PUT' && path === '/tags/t1') return Promise.resolve({ id: 't1', name: 'Holiday', updatedAt: '2026-11-27T10:02:00.000Z' })
      if (method === 'DELETE' && path === '/tags/t1') return Promise.resolve(undefined)
      return Promise.resolve([])
    })

    const wrapper = mount(TagsView, {
      global: {
        plugins: [i18n],
        stubs: {
          UiDialog: { template: '<div v-if="modelValue"><slot /></div>', props: ['modelValue', 'title', 'busy'] },
        },
      },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('Vacation')

    // Create tag
    const addBtn = wrapper.findAll('button').find((b) => b.text().includes(en.tags.add))!
    await addBtn.trigger('click')
    await wrapper.get('input').setValue('Gifts')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('POST', '/tags', { name: 'Gifts' })

    // Rename tag
    await wrapper.get(`button[aria-label="${en.tags.rename}"]`).trigger('click')
    await wrapper.get('input').setValue('Holiday')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('PUT', '/tags/t1', { name: 'Holiday', updatedAt: initial[0]!.updatedAt })

    // Delete tag
    await wrapper.get(`button[aria-label="${en.common.delete}"]`).trigger('click')
    const confirmDelete = wrapper.findAll('button').find((b) => b.classes().includes('monet-button--danger'))!
    await confirmDelete.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('DELETE', '/tags/t1')
  })
})
