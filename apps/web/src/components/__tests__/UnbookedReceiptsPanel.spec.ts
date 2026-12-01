import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import UnbookedReceiptsPanel from '../UnbookedReceiptsPanel.vue'

const { api } = vi.hoisted(() => ({ api: vi.fn<(method: string, path: string) => Promise<unknown>>() }))
vi.mock('@/api/client', async (importOriginal) => ({ ...await importOriginal<typeof import('@/api/client')>(), api }))

async function mountPanel(initialUrl = '/transactions?tab=unbooked') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/transactions', name: 'transactions', component: { template: '<div />' } },
      { path: '/receipts/:id', name: 'receipt', component: { template: '<div />' } },
    ],
  })
  await router.push(initialUrl)
  await router.isReady()

  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  const wrapper = mount(UnbookedReceiptsPanel, {
    global: { plugins: [router, i18n] },
  })
  await flushPromises()
  return { wrapper, router }
}

describe('UnbookedReceiptsPanel', () => {
  beforeEach(() => {
    api.mockReset()
  })

  it('requests unbooked receipts, emits total count, and shows eKasa pause notice', async () => {
    api.mockImplementation((_method, path) => {
      if (path.startsWith('/receipts?')) {
        return Promise.resolve({
          page: 1,
          pageSize: 25,
          total: 1,
          items: [{
            id: 'rec-unbooked',
            status: 'NEEDS_REVIEW',
            failureReason: null,
            duplicateOfReceiptId: null,
            accountId: null,
            beneficiaryId: null,
            merchantId: 'm-1',
            merchantName: 'Corner Shop',
            locationId: null,
            transactionId: null,
            issuedAt: '2026-03-15T10:00:00Z',
            occurredOn: '2026-03-15',
            totalAmount: '6.40',
            currency: 'EUR',
            receiptType: 'PD',
            reviewReasons: [],
            createdAt: '2026-03-15T10:00:00Z',
            updatedAt: '2026-03-15T10:00:00Z',
          }],
        })
      }
      if (path === '/receipts/lookup-status') {
        return Promise.resolve({ paused: true, usedToday: 12, dailyCap: 200 })
      }
      return Promise.resolve({})
    })

    const { wrapper } = await mountPanel()
    expect(api).toHaveBeenCalledWith('GET', '/receipts?unbooked=true&page=1&pageSize=25')
    expect(wrapper.emitted('count')).toEqual([[1]])
    expect(wrapper.text()).toContain('Corner Shop')
    expect(wrapper.text()).toContain('Receipt lookups are paused')
    expect(wrapper.text()).toContain('Lookups today: 12 of 200')
    expect(wrapper.find('select').text()).not.toContain('Processed')
  })

  it('shows the unbooked empty-state message when all receipts are booked', async () => {
    api.mockImplementation((_method, path) => {
      if (path.startsWith('/receipts?')) return Promise.resolve({ page: 1, pageSize: 25, total: 0, items: [] })
      return Promise.resolve({ paused: false, usedToday: 0, dailyCap: 200 })
    })

    const { wrapper } = await mountPanel()
    expect(wrapper.text()).toContain('No unbooked receipts. Booked receipts appear in the Ledger tab.')
    expect(wrapper.emitted('count')).toEqual([[0]])
  })
})
