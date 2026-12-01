import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import { useAuthStore } from '@/stores/auth'
import ShoppingListsView from '../ShoppingListsView.vue'

const apiMock = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: [string, string, unknown?]) => apiMock(...args),
}))

const pushMock = vi.fn<(...args: unknown[]) => void>()
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: pushMock }),
}))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

const sampleList = {
  id: 'list-1',
  name: 'Vianoce 2026',
  status: 'ACTIVE',
  isTemplate: false,
  eventId: 'ev-1',
  eventName: 'Vianoce 2026',
  createdById: 'u-1',
  itemCount: 1,
  pendingCount: 1,
  checkedCount: 0,
  purchasedCount: 0,
  items: [
    {
      id: 'item-1',
      listId: 'list-1',
      label: 'Maslo',
      productId: 'p-1',
      productName: 'Maslo',
      productVariantId: null,
      variantName: null,
      customName: null,
      quantity: '2',
      unit: 'PIECE',
      note: null,
      status: 'PENDING',
      preferredMerchantId: null,
      preferredMerchantName: null,
      purchasedReceiptItemId: null,
      requestedById: null,
      requestedByName: null,
      position: 0,
      createdAt: '2026-11-20T00:00:00.000Z',
      updatedAt: '2026-11-20T00:00:00.000Z',
    },
  ],
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z',
}

describe('ShoppingListsView', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    apiMock.mockReset()
    pushMock.mockReset()
  })

  it('renders lists and cheapest-shop optimization for ADULT users', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-1', role: 'ADULT', locale: 'en', mustChangePassword: false }

    apiMock.mockImplementation(async (method, path) => {
      if (method === 'GET' && path === '/shopping-lists') return [sampleList]
      if (method === 'GET' && path === '/products') return [{ id: 'p-1', name: 'Maslo', defaultUnit: 'PIECE' }]
      if (method === 'GET' && path === '/events/options') return [{ id: 'ev-1', name: 'Vianoce 2026' }]
      if (method === 'GET' && path.startsWith('/shopping-lists/list-1/optimize')) {
        return {
          listId: 'list-1',
          asOf: '2026-11-20',
          lookbackDays: 180,
          totalItemCount: 1,
          pricedItemCount: 1,
          unpricedItemIds: [],
          itemBestPrices: [],
          singleShopRanking: [
            {
              merchantId: 'm-1',
              merchantName: 'Lidl',
              coveredCount: 1,
              totalPricedCount: 1,
              coveragePct: '100.0',
              estimatedTotalEur: '4.58',
              deltaVsCheapestEur: '0.00',
              promoCount: 1,
              missingItemIds: [],
              lines: [],
            },
          ],
          bestSplitPlan: null,
        }
      }
      return []
    })

    const wrapper = mount(ShoppingListsView, { global: { plugins: [i18n] } })
    await flushPromises()

    expect(wrapper.text()).toContain('Vianoce 2026')
    expect(wrapper.text()).toContain('Maslo')
    expect(wrapper.text()).toContain('Lidl')
    expect(wrapper.text()).toContain('Cheapest')
  })

  it('shows simplified request mode for CHILD users without calling optimizer or displaying prices', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-2', role: 'CHILD', locale: 'en', mustChangePassword: false }

    apiMock.mockImplementation(async (method, path) => {
      if (method === 'GET' && path === '/shopping-lists') return [sampleList]
      if (method === 'POST' && path === '/shopping-lists/list-1/items') return { id: 'item-2', label: 'Jablká' }
      return []
    })

    const wrapper = mount(ShoppingListsView, { global: { plugins: [i18n] } })
    await flushPromises()

    expect(wrapper.text()).toContain('Vianoce 2026')
    expect(wrapper.text()).toContain('Request item')
    expect(wrapper.text()).not.toContain('Where to shop cheapest')
    expect(apiMock).not.toHaveBeenCalledWith('GET', expect.stringContaining('/optimize'))
    // CHILD can also tap "I'm at the shop" on an active list.
    expect(wrapper.find('[data-test="at-shop-start"]').exists()).toBe(true)
  })

  it('supports zero-permission At-the-shop start, extend, end, other shoppers display, and hides on completed lists', async () => {
    const auth = useAuthStore()
    auth.user = { id: 'u-1', role: 'ADULT', locale: 'en', mustChangePassword: false }

    const futureIso = new Date(Date.now() + 60 * 60_000).toISOString()
    let activeListState: Record<string, unknown> = {
      ...sampleList,
      myActiveSession: null,
      activeShoppers: [{ userId: 'u-2', name: 'Boris', expiresAt: futureIso }],
    }

    apiMock.mockImplementation(async (method, path) => {
      if (method === 'GET' && path === '/shopping-lists') return [activeListState]
      if (method === 'GET' && path === '/products') return []
      if (method === 'GET' && path === '/events/options') return []
      if (method === 'GET' && path.startsWith('/shopping-lists/list-1/optimize')) {
        return {
          listId: 'list-1',
          asOf: '2026-11-20',
          lookbackDays: 180,
          totalItemCount: 1,
          pricedItemCount: 0,
          unpricedItemIds: ['item-1'],
          itemBestPrices: [],
          singleShopRanking: [],
          bestSplitPlan: null,
        }
      }
      if (method === 'POST' && path === '/shopping-lists/list-1/shop-session') {
        activeListState = {
          ...activeListState,
          myActiveSession: { id: 's-mine', userId: 'u-1', userName: 'Anna', startedAt: new Date().toISOString(), expiresAt: futureIso },
        }
        return { id: 's-mine', listId: 'list-1', startedAt: new Date().toISOString(), expiresAt: futureIso }
      }
      if (method === 'DELETE' && path === '/shopping-lists/list-1/shop-session') {
        activeListState = { ...activeListState, myActiveSession: null }
        return undefined
      }
      return []
    })

    const wrapper = mount(ShoppingListsView, { global: { plugins: [i18n] } })
    await flushPromises()

    expect(wrapper.find('[data-test="at-shop-others"]').text()).toContain('Boris')
    expect(wrapper.find('[data-test="at-shop-start"]').exists()).toBe(true)

    // Start session
    await wrapper.find('[data-test="at-shop-start"]').trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('POST', '/shopping-lists/list-1/shop-session', { durationMinutes: 90 })
    expect(wrapper.find('[data-test="at-shop-extend"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="at-shop-end"]').exists()).toBe(true)

    // Extend session
    await wrapper.find('[data-test="at-shop-extend"]').trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('POST', '/shopping-lists/list-1/shop-session', { durationMinutes: 90 })

    // End session
    await wrapper.find('[data-test="at-shop-end"]').trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('DELETE', '/shopping-lists/list-1/shop-session')
    expect(wrapper.find('[data-test="at-shop-start"]').exists()).toBe(true)
    wrapper.unmount()

    // Non-ACTIVE (COMPLETED) list hides the at-shop bar.
    activeListState = { ...sampleList, status: 'COMPLETED', myActiveSession: null, activeShoppers: [] }
    const completedWrapper = mount(ShoppingListsView, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(completedWrapper.find('[data-test="at-shop"]').exists()).toBe(false)
    completedWrapper.unmount()
  })
})

