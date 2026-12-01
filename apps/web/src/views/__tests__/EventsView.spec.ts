import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import EventsView from '../EventsView.vue'

const apiMock = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()
vi.mock('@/api/client', () => ({
  api: (...args: [string, string, unknown?]) => apiMock(...args),
}))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

describe('EventsView (recurring events & seasonal planning)', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('renders upcoming seasonal events and prepares the next occurrence on click', async () => {
    const existingEvent = {
      id: 'ev-2025',
      name: 'Vianoce 2025',
      description: 'Christmas',
      budget: '500.00',
      startDate: '2025-12-24',
      endDate: '2025-12-26',
      recurrence: 'YEARLY',
      dateRule: 'FIXED_DATE',
      recurrenceMonth: 12,
      recurrenceDay: 24,
      easterOffsetDays: null,
      leadDays: 45,
      seriesId: 'ser-1',
      occurrenceYear: 2025,
      occurrenceMonth: null,
      spentAmount: '120.00',
      tags: [],
      updatedAt: '2025-12-01T00:00:00.000Z',
    }
    const created2026 = {
      ...existingEvent,
      id: 'ev-2026',
      name: 'Vianoce 2026',
      startDate: '2026-12-24',
      endDate: '2026-12-26',
      occurrenceYear: 2026,
      spentAmount: '0.00',
    }

    apiMock.mockImplementation(async (method, path) => {
      if (method === 'GET' && path === '/events') return [existingEvent]
      if (method === 'GET' && path === '/tags') return []
      if (method === 'GET' && path === '/events/upcoming') {
        return {
          asOf: '2026-11-15',
          items: [
            {
              seriesId: 'ser-1',
              sourceEventId: 'ev-2025',
              sourceEventName: 'Vianoce 2025',
              existingEventId: null,
              existingEventName: null,
              recurrence: 'YEARLY',
              dateRule: 'FIXED_DATE',
              leadDays: 45,
              targetDate: '2026-12-24',
              planningStartsOn: '2026-11-09',
              daysUntil: 39,
              isInLeadWindow: true,
              occurrenceYear: 2026,
              occurrenceMonth: null,
              suggestedName: 'Vianoce 2026',
              historicalProductCount: 4,
            },
          ],
        }
      }
      if (method === 'POST' && path === '/events/ev-2025/next-occurrence') return created2026
      if (method === 'GET' && path === '/events/ev-2026') {
        return { ...created2026, receiptItems: [], transactions: [] }
      }
      if (method === 'GET' && path === '/events/ev-2026/historical-items') {
        return {
          eventId: 'ev-2026',
          seriesId: 'ser-1',
          occurrenceCount: 2,
          items: [
            {
              productId: 'p1',
              productName: 'Kapor',
              productVariantId: null,
              categoryId: null,
              categoryNameEn: null,
              categoryNameSk: null,
              unit: 'KG',
              purchaseCount: 2,
              lastPurchasedOn: '2025-12-20',
              lastQuantity: '2',
              lastTotalPrice: '12.00',
              lastNormalizedUnitPrice: '6.0000',
              lastMerchantId: 'm1',
              lastMerchantName: 'Tesco',
              occurrenceNames: ['Vianoce 2025'],
            },
          ],
        }
      }
      return []
    })

    const wrapper = mount(EventsView, {
      global: { plugins: [i18n] },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Upcoming seasonal events')
    expect(wrapper.text()).toContain('Vianoce 2026')
    expect(wrapper.text()).toContain('Yearly · 24.12.')

    const prepareBtn = wrapper.findAll('button').find((b) => b.text().includes('Prepare next occurrence'))
    expect(prepareBtn).toBeDefined()
    await prepareBtn!.trigger('click')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('POST', '/events/ev-2025/next-occurrence', {})
    expect(wrapper.text()).toContain('Created “Vianoce 2026”.')
  })
})
