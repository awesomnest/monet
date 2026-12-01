import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { describe, expect, it } from 'vitest'
import en from '@/i18n/en'
import UiDataTable from '../ui/UiDataTable.vue'

const headers = [{ title: 'Name', key: 'name' }]
const items = Array.from({ length: 12 }, (_, index) => ({ id: String(index), name: `Record ${index + 1}` }))
const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
const global = { plugins: [i18n] }

describe('UiDataTable', () => {
  it('pages a local list and resets the page when the size changes', async () => {
    const wrapper = mount(UiDataTable, { global, props: { label: 'Catalogue', empty: 'Empty', headers, items } })
    expect(wrapper.findAll('tbody tr')).toHaveLength(10)
    await wrapper.get('button[aria-label="Next page"]').trigger('click')
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    expect(wrapper.text()).toContain('Page 2 of 2')
    await wrapper.get('select').setValue('-1')
    expect(wrapper.findAll('tbody tr')).toHaveLength(12)
    const changes = wrapper.emitted('update:page') ?? []
    expect(changes[changes.length - 1]).toEqual([1])
    wrapper.unmount()
  })

  it('keeps the server page intact while requesting the next page', async () => {
    const wrapper = mount(UiDataTable, {
      global,
      props: { label: 'Audit', empty: 'Empty', headers, items: items.slice(-2), total: 80, page: 2, pageSize: 25 },
    })
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    expect(wrapper.find('select').exists()).toBe(false)
    expect(wrapper.text()).toContain('Page 2 of 4')
    await wrapper.get('button[aria-label="Next page"]').trigger('click')
    expect(wrapper.emitted('update:page')).toEqual([[3]])
    wrapper.unmount()
  })
})
