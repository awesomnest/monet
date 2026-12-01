import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { PriceAlertRule } from '@/api/priceAlerts'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

import PriceAlertRuleDialog from '../PriceAlertRuleDialog.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

describe('PriceAlertRuleDialog', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('validates target price and posts a MAX_PRICE rule for a fixed product', async () => {
    const savedRule: PriceAlertRule = {
      id: 'rule-1',
      kind: 'MAX_PRICE',
      productId: 'prod-1',
      categoryId: null,
      unit: 'KG',
      targetUnitPrice: '9.5000',
      thresholdPercent: null,
      direction: null,
      isActive: true,
      createdAt: '2026-11-27T10:00:00.000Z',
      updatedAt: '2026-11-27T10:00:00.000Z',
      product: { id: 'prod-1', name: 'Butter', brandName: 'Rajo', defaultUnit: 'KG' },
      category: null,
    }
    apiMock.mockResolvedValueOnce(savedRule)

    const wrapper = mount(PriceAlertRuleDialog, {
      props: {
        modelValue: false,
        fixedProduct: { id: 'prod-1', name: 'Rajo · Butter', defaultUnit: 'KG' },
      },
      global: {
        plugins: [i18n],
        stubs: {
          UiDialog: { template: '<div v-if="modelValue"><slot /></div>', props: ['modelValue', 'title'] },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiPicker: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })

    await wrapper.setProps({ modelValue: true })
    await flushPromises()

    const submitBtn = wrapper.get('button[type="submit"]')
    expect(submitBtn.attributes('disabled')).toBeDefined()

    const input = wrapper.get('input')
    await input.setValue('9,50')
    expect(submitBtn.attributes('disabled')).toBeUndefined()

    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('POST', '/price-alerts/rules', {
      kind: 'MAX_PRICE',
      productId: 'prod-1',
      unit: 'KG',
      targetUnitPrice: '9.50',
    })
    expect(wrapper.emitted('saved')?.[0]).toEqual([savedRule])
  })

  it('edits an existing PERCENT_CHANGE rule via PUT with optimistic updatedAt', async () => {
    const existing: PriceAlertRule = {
      id: 'rule-2',
      kind: 'PERCENT_CHANGE',
      productId: null,
      categoryId: 'cat-1',
      unit: null,
      targetUnitPrice: null,
      thresholdPercent: 20,
      direction: 'UP',
      isActive: true,
      createdAt: '2026-11-27T10:00:00.000Z',
      updatedAt: '2026-11-27T10:00:00.000Z',
      product: null,
      category: { id: 'cat-1', nameEn: 'Dairy', nameSk: 'Mliečne' },
    }
    apiMock.mockResolvedValueOnce({ ...existing, thresholdPercent: 25 })

    const wrapper = mount(PriceAlertRuleDialog, {
      props: { modelValue: false, editing: existing },
      global: {
        plugins: [i18n],
        stubs: {
          UiDialog: { template: '<div v-if="modelValue"><slot /></div>', props: ['modelValue', 'title'] },
          UiSelect: { template: '<select />', props: ['modelValue', 'items', 'label'] },
          UiPicker: { template: '<select />', props: ['modelValue', 'items', 'label'] },
        },
      },
    })

    await wrapper.setProps({ modelValue: true })
    await flushPromises()

    await wrapper.get('input').setValue('25')
    await wrapper.get('form').trigger('submit.prevent')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('PUT', '/price-alerts/rules/rule-2', {
      kind: 'PERCENT_CHANGE',
      unit: null,
      targetUnitPrice: null,
      thresholdPercent: 25,
      direction: 'UP',
      updatedAt: existing.updatedAt,
    })
  })
})
