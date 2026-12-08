import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '@/i18n/en'
import type { AiCheckSnapshot } from '@/api/types'
import type { SocketConnectionState } from '@/composables/useAiCheckSocket'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const connectMock = vi.fn<() => void>()
const disconnectMock = vi.fn<() => void>()
const snapshotRef = ref<AiCheckSnapshot | null>(null)
const connectionStateRef = ref<SocketConnectionState>('disconnected')
const routeQuery = ref<Record<string, string>>({})

vi.mock('@/api/client', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  ApiError: class ApiError extends Error {
    constructor(public status: number, public code: string) {
      super(code)
    }
  },
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: routeQuery.value }),
}))
vi.mock('@/composables/useAiCheckSocket', () => ({
  useAiCheckSocket: () => ({
    connectionState: connectionStateRef,
    snapshot: snapshotRef,
    connect: connectMock,
    disconnect: disconnectMock,
  }),
}))

import InboxView from '../InboxView.vue'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

function inboxPage(overrides: Partial<{ unknown: number; suggested: number; alerts: number }> = {}) {
  const unknown = overrides.unknown ?? 2
  const suggested = overrides.suggested ?? 0
  const alerts = overrides.alerts ?? 0
  return {
    items: [],
    counts: {
      ...(unknown ? { UNKNOWN_PRODUCT: unknown } : {}),
      ...(suggested ? { AI_SUGGESTION: suggested } : {}),
      ...(alerts ? { ACCOUNT_REQUIRED: alerts } : {}),
    },
    total: unknown + suggested + alerts,
    page: 1,
    pageSize: 20,
    totalPages: 1,
    aiReady: true,
  }
}

describe('InboxView alerts focus & deep-linked AI actions', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    apiMock.mockReset()
    connectMock.mockReset()
    disconnectMock.mockReset()
    snapshotRef.value = null
    connectionStateRef.value = 'disconnected'
    routeQuery.value = {}
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('loads bucket=ALERTS by default and displays the Product Mapping summary banner', async () => {
    apiMock.mockResolvedValueOnce(inboxPage({ unknown: 2, suggested: 3, alerts: 0 }))

    const wrapper = mount(InboxView, {
      global: {
        plugins: [i18n],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('GET', '/inbox?page=1&pageSize=20&status=OPEN&bucket=ALERTS')
    expect(wrapper.text()).toContain('5 unmapped products waiting (3 AI suggestions ready).')
    expect(wrapper.text()).toContain('Open Product Mapping')
    wrapper.unmount()
  })

  it('connects socket on deep-linked product check, displays realtime states, and reloads silently', async () => {
    routeQuery.value = { type: 'UNKNOWN_PRODUCT' }
    apiMock.mockResolvedValueOnce(inboxPage({ unknown: 3, suggested: 0 }))

    const wrapper = mount(InboxView, {
      global: {
        plugins: [i18n],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()
    expect(connectMock).toHaveBeenCalledTimes(1)

    apiMock.mockResolvedValueOnce({ queued: 3, runId: 'run-1' })
    const aiButton = wrapper.findAll('button').find((button) => button.text().includes('Check Inbox with AI'))!
    await aiButton.trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('POST', '/inbox/ai-check')
    expect(wrapper.text()).toContain('Queued 3 unmapped items for AI suggestions.')

    connectionStateRef.value = 'connected'
    snapshotRef.value = {
      runId: 'run-1',
      status: 'RUNNING',
      trigger: 'MANUAL',
      startedAt: '2026-12-03T10:00:00.000Z',
      updatedAt: '2026-12-03T10:00:01.000Z',
      finishedAt: null,
      counts: { total: 3, queued: 1, processing: 1, suggested: 1, unmatched: 0, retrying: 0, rejected: 0, failed: 0 },
      lastError: null,
      recentItems: [
        {
          inboxItemId: 'item-1',
          receiptId: 'rec-1',
          rawName: 'MLIEKO 1L',
          merchantName: 'Lidl',
          state: 'SUGGESTED',
          source: 'AI',
          productName: 'Mlieko 1L',
          confidence: 0.92,
          updatedAt: '2026-12-03T10:00:01.000Z',
        },
      ],
    }
    await flushPromises()

    expect(wrapper.text()).toContain('Live AI check')
    expect(wrapper.text()).toContain('1 of 3 processed')
    expect(wrapper.text()).toContain('Suggested: 1')
    expect(wrapper.text()).toContain('MLIEKO 1L')
    expect(wrapper.text()).toContain('Suggested: Mlieko 1L (92%)')

    apiMock.mockResolvedValueOnce(inboxPage({ unknown: 1, suggested: 2 }))
    await vi.advanceTimersByTimeAsync(450)
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('GET', '/inbox?page=1&pageSize=20&status=OPEN&type=UNKNOWN_PRODUCT')

    apiMock.mockResolvedValueOnce(inboxPage({ unknown: 0, suggested: 2 }))
    snapshotRef.value = {
      runId: 'run-1',
      status: 'COMPLETED_WITH_ERRORS',
      trigger: 'MANUAL',
      startedAt: '2026-12-03T10:00:00.000Z',
      updatedAt: '2026-12-03T10:00:03.000Z',
      finishedAt: '2026-12-03T10:00:03.000Z',
      counts: { total: 3, queued: 0, processing: 0, suggested: 1, unmatched: 1, retrying: 0, rejected: 1, failed: 0 },
      lastError: { code: 'AI_PROVIDER_REJECTED' },
      recentItems: [],
    }
    await flushPromises()
    await vi.advanceTimersByTimeAsync(10)
    await flushPromises()

    expect(wrapper.text()).toContain('Completed with errors')
    expect(wrapper.text()).toContain('3 of 3 processed')

    const closeButton = wrapper.findAll('button').find((button) => button.text().includes('Close'))!
    await closeButton.trigger('click')
    expect(wrapper.text()).not.toContain('Live AI check')

    wrapper.unmount()
  })

  it('triggers refresh and 1-click Approve when viewing AI_SUGGESTION rows', async () => {
    routeQuery.value = { type: 'AI_SUGGESTION' }
    const suggestedItem = {
      id: 'item-ai-1',
      type: 'AI_SUGGESTION',
      status: 'OPEN',
      entityType: 'RECEIPT_ITEM',
      entityId: 'line-1',
      payload: { productName: 'Kečup', variant: { name: 'Kečup jemný', sizeAmount: '1', sizeUnit: 'PIECE' }, confidence: 0.93 },
      context: {
        name: 'Kečup jemný bez E',
        receiptId: 'rec-1',
        originalReceiptId: null,
        merchantName: 'Lidl',
        occurredOn: '2026-12-01',
        totalAmount: '1.99',
        suggestedProductName: 'Kečup',
        suggestedVariantName: 'Kečup jemný',
        suggestedCategoryNameSk: 'Potraviny',
        suggestedCategoryNameEn: 'Groceries',
        suggestedConfidence: 0.93,
      },
      createdAt: '2026-12-01T10:00:00.000Z',
    }
    apiMock.mockResolvedValueOnce({
      items: [suggestedItem],
      counts: { AI_SUGGESTION: 1 },
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      aiReady: true,
    })

    const wrapper = mount(InboxView, {
      global: {
        plugins: [i18n],
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Kečup · Kečup jemný · Groceries · 93%')

    apiMock.mockResolvedValueOnce({ queued: 1, runId: 'run-2' })
    apiMock.mockResolvedValueOnce({
      items: [suggestedItem],
      counts: { AI_SUGGESTION: 1 },
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      aiReady: true,
    })
    const refreshBtn = wrapper.findAll('button').find((button) => button.text().includes('Refresh open AI suggestions'))!
    await refreshBtn.trigger('click')
    await flushPromises()
    expect(apiMock).toHaveBeenCalledWith('POST', '/inbox/ai-check', { includeOpenSuggestions: true })

    apiMock.mockResolvedValueOnce({ ...suggestedItem, status: 'RESOLVED' })
    apiMock.mockResolvedValueOnce(inboxPage({ unknown: 0, suggested: 0 }))
    const approveBtn = wrapper.findAll('button').find((button) => button.text().trim() === 'Approve')!
    await approveBtn.trigger('click')
    await flushPromises()

    expect(apiMock).toHaveBeenCalledWith('POST', '/inbox/item-ai-1/resolve', {})
    wrapper.unmount()
  })
})
