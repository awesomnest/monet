<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { Inbox, RefreshCw } from '@lucide/vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPagination from '@/components/ui/UiPagination.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { api, ApiError } from '@/api/client'
import {
  INBOX_TYPES,
  type AiInboxCheckResult,
  type InboxBulkResult,
  type InboxDecision,
  type InboxItem,
  type InboxPage,
  type InboxType,
} from '@/api/types'
import AiCheckStatusPanel from '@/components/AiCheckStatusPanel.vue'
import ReceiptClassificationPanel from '@/components/ReceiptClassificationPanel.vue'
import InboxDecisionDialog from '@/components/inbox/InboxDecision.vue'
import { useAiCheckSocket } from '@/composables/useAiCheckSocket'
import { inboxChanged } from '@/utils/inboxUpdates'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'

const { t, te, locale } = useI18n()
const route = useRoute()
const aiSocket = useAiCheckSocket()
const batchId = computed(() => (typeof route.query.batch === 'string' ? route.query.batch : null))
const focusedReceipt = computed(() => typeof route.query.receipt === 'string' ? route.query.receipt : null)
const focusedType = computed(() => INBOX_TYPES.find((type) => type === route.query.type) ?? null)
const data = ref<InboxPage | null>(null)
const filter = ref<InboxType | null>(null)
const loading = ref(false)
const busy = ref(false)
const listError = ref('')
const actionError = ref('')
const actionStatus = ref('')
const active = ref<InboxItem | null>(null)
const selected = ref<string[]>([])
const prepared = ref<Record<string, InboxDecision>>({})
const bulk = ref<InboxBulkResult[] | null>(null)
const labels = ref<Record<string, string>>({})
const confidenceDialog = ref(false)
const minimumConfidence = ref('90')
const dismissedRunId = ref<string | null>(null)
const pageSize = 20
let lastRequest = 0
let reloadTimer: ReturnType<typeof setTimeout> | undefined

const PRODUCT_TYPES: InboxType[] = ['AI_SUGGESTION', 'UNKNOWN_PRODUCT']
const ALERT_TYPES: InboxType[] = INBOX_TYPES.filter((type) => !PRODUCT_TYPES.includes(type))

const items = computed(() => data.value?.items ?? [])
const counts = computed(() => data.value?.counts ?? {})
const total = computed(() => Object.values(counts.value).reduce((sum, count) => sum + count, 0))
const productTotal = computed(() => (counts.value.AI_SUGGESTION ?? 0) + (counts.value.UNKNOWN_PRODUCT ?? 0))
const aiSuggestionCount = computed(() => counts.value.AI_SUGGESTION ?? 0)
const alertsTotal = computed(() => ALERT_TYPES.reduce((sum, type) => sum + (counts.value[type] ?? 0), 0))
const isAlertInboxMode = computed(() => !filter.value && !batchId.value && !focusedReceipt.value)
const displayTotal = computed(() => (isAlertInboxMode.value ? alertsTotal.value : total.value))

const showLiveStatus = computed(() =>
  Boolean(
    aiSocket.snapshot.value &&
      aiSocket.snapshot.value.status !== 'IDLE' &&
      aiSocket.snapshot.value.counts.total > 0 &&
      aiSocket.snapshot.value.runId !== dismissedRunId.value,
  ),
)
const groups = computed(() =>
  INBOX_TYPES.flatMap((type) => {
    const members = items.value.filter((item) => item.type === type)
    return members.length ? [{ type, members }] : []
  }),
)
const typeOptions = computed(() => {
  const pool = batchId.value || focusedReceipt.value || focusedType.value ? INBOX_TYPES : ALERT_TYPES
  return pool
    .filter((type) => counts.value[type] || type === filter.value)
    .map((type) => ({
      value: type,
      title: `${t(`inbox.types.${type}`)} (${counts.value[type] ?? 0})`,
    }))
})
const isClassification = (item: InboxItem) => item.type === 'UNKNOWN_PRODUCT' || item.type === 'AI_SUGGESTION'
const bulkItems = computed(() => items.value.filter((item) => !isClassification(item)))
const allSelected = computed(
  () => bulkItems.value.length > 0 && selected.value.length === bulkItems.value.length,
)
const missingDecisions = computed(() =>
  items.value.filter(
    (item) =>
      selected.value.includes(item.id) &&
      !prepared.value[item.id] &&
      ([
        'UNKNOWN_CATEGORY',
        'ACCOUNT_REQUIRED',
        'UNREADABLE_QR',
        'POSSIBLE_DUPLICATE',
        'RECEIPT_TOTAL_MISMATCH',
      ].includes(item.type)),
  ),
)
const threshold = computed(() => {
  const input = String(minimumConfidence.value).trim().replace(',', '.')
  const percent = Number(input)
  return input && Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent / 100 : null
})

async function load(page = 1, silent = false): Promise<void> {
  const request = ++lastRequest
  if (!silent) {
    loading.value = true
    listError.value = ''
  }
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    status: 'OPEN',
  })
  if (filter.value) query.set('type', filter.value)
  else if (isAlertInboxMode.value) query.set('bucket', 'ALERTS')
  if (batchId.value) query.set('receiptBatchId', batchId.value)
  if (focusedReceipt.value) query.set('receiptId', focusedReceipt.value)
  try {
    const result = await api<InboxPage>('GET', `/inbox?${query}`)
    if (request !== lastRequest) return
    if (page > 1 && page > result.totalPages) {
      await load(Math.max(1, result.totalPages), silent)
      return
    }
    data.value = result
    if (result.aiReady) aiSocket.connect()
    const visible = new Set(result.items.map(({ id }) => id))
    selected.value = selected.value.filter((id) => visible.has(id))
    prepared.value = Object.fromEntries(
      Object.entries(prepared.value).filter(([id]) => visible.has(id)),
    )
  } catch (error) {
    if (!silent && request === lastRequest) listError.value = errorText(error, t)
  } finally {
    if (!silent && request === lastRequest) loading.value = false
  }
}

function scheduleRealtimeReload(immediate = false): void {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    reloadTimer = undefined
    void load(data.value?.page ?? 1, true)
  }, immediate ? 0 : 400)
}

function filterBy(type: InboxType | null): void {
  filter.value = type
  selected.value = []
  prepared.value = {}
  void load(1)
}

function setSelected(id: string, checked: boolean): void {
  if (checked && !selected.value.includes(id)) selected.value = [...selected.value, id]
  else if (!checked) selected.value = selected.value.filter((value) => value !== id)
}

function title(item: InboxItem): string {
  if (item.type === 'UNREADABLE_QR' && typeof item.payload?.fileName === 'string')
    return item.payload.fileName
  return item.context.name ?? item.context.merchantName ?? t(`inbox.types.${item.type}`)
}

function priceDetails(item: InboxItem): string | null {
  const { unitPrice, medianUnitPrice, unit } = item.payload ?? {}
  if (
    typeof unitPrice !== 'string' ||
    typeof medianUnitPrice !== 'string' ||
    typeof unit !== 'string'
  )
    return null
  const currency = new Intl.NumberFormat(locale.value, {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 4,
  })
  const label = t(`catalogue.units.${unit}`)
  return t('inbox.priceDetails', {
    price: currency.format(unitPrice as unknown as number),
    median: currency.format(medianUnitPrice as unknown as number),
    unit: label,
  })
}

function failureDetails(item: InboxItem): string | null {
  const reason = item.payload?.reason
  const key =
    item.type === 'UNREADABLE_QR'
      ? `errors.${String(reason)}`
      : `receipts.failure.${String(reason)}`
  return typeof reason === 'string' && te(key) ? t(key) : null
}

function suggestionSummary(item: InboxItem): string | null {
  if (item.type !== 'AI_SUGGESTION' || !item.context.suggestedProductName) return null
  const category =
    locale.value === 'sk'
      ? (item.context.suggestedCategoryNameSk ?? item.context.suggestedCategoryNameEn)
      : (item.context.suggestedCategoryNameEn ?? item.context.suggestedCategoryNameSk)
  const variant =
    item.context.suggestedVariantName &&
    item.context.suggestedVariantName !== item.context.suggestedProductName
      ? item.context.suggestedVariantName
      : null
  const confidence =
    typeof item.context.suggestedConfidence === 'number'
      ? `${Math.round(item.context.suggestedConfidence * 100)}%`
      : null
  return [item.context.suggestedProductName, variant, category, confidence].filter(Boolean).join(' · ')
}

function open(item: InboxItem): void {
  actionError.value = ''
  actionStatus.value = ''
  active.value = item
}

function openConfidenceDialog(): void {
  actionError.value = ''
  confidenceDialog.value = true
}

function prepare(decision: InboxDecision): void {
  if (!active.value) return
  const id = active.value.id
  prepared.value = { ...prepared.value, [id]: decision }
  setSelected(id, true)
  active.value = null
}

async function quickApprove(item: InboxItem): Promise<void> {
  if (busy.value) return
  busy.value = true
  actionError.value = ''
  bulk.value = null
  try {
    await api('POST', `/inbox/${item.id}/resolve`, {})
    inboxChanged()
    actionStatus.value = t('inbox.resolved')
    await load(data.value?.page)
  } catch (error) {
    actionError.value = errorText(error, t)
  } finally {
    busy.value = false
  }
}

async function decide(decision?: InboxDecision): Promise<void> {
  if (!active.value || busy.value) return
  const id = active.value.id
  busy.value = true
  actionError.value = ''
  bulk.value = null
  try {
    await api('POST', `/inbox/${id}/${decision ? 'resolve' : 'dismiss'}`, decision)
    active.value = null
    inboxChanged()
    actionStatus.value = t(decision ? 'inbox.resolved' : 'inbox.dismissed')
    await load(data.value?.page)
  } catch (error) {
    actionError.value = errorText(error, t)
    if (decision && error instanceof ApiError && error.code === 'RECEIPT_RETRY_FAILED') {
      await load(data.value?.page)
    }
  } finally {
    busy.value = false
  }
}

async function resolveBulk(confidence?: number): Promise<void> {
  if (busy.value) return
  if (confidence === undefined && (!selected.value.length || missingDecisions.value.length)) return
  busy.value = true
  actionError.value = ''
  actionStatus.value = ''
  bulk.value = null
  labels.value = Object.fromEntries(items.value.map((item) => [item.id, title(item)]))
  try {
    const body =
      confidence === undefined
        ? { decisions: selected.value.map((id) => ({ id, ...prepared.value[id] })) }
        : { minimumConfidence: confidence }
    const result = await api<InboxBulkResult[]>('POST', '/inbox/bulk-resolve', body)
    inboxChanged()
    bulk.value = result
    const succeeded = new Set(result.filter((item) => item.success).map(({ id }) => id))
    selected.value = selected.value.filter((id) => !succeeded.has(id))
    confidenceDialog.value = false
    await load(data.value?.page)
  } catch (error) {
    actionError.value = errorText(error, t)
  } finally {
    busy.value = false
  }
}

async function checkInboxWithAi(includeOpenSuggestions = false): Promise<void> {
  if (busy.value || loading.value) return
  busy.value = true
  actionError.value = ''
  actionStatus.value = ''
  bulk.value = null
  dismissedRunId.value = null
  aiSocket.connect()
  try {
    const result = includeOpenSuggestions
      ? await api<AiInboxCheckResult>('POST', '/inbox/ai-check', { includeOpenSuggestions: true })
      : await api<AiInboxCheckResult>('POST', '/inbox/ai-check')
    actionStatus.value = result.queued > 0
      ? t('inbox.aiCheckQueued', { count: result.queued })
      : t('inbox.aiCheckEmpty')
    if (includeOpenSuggestions && result.queued > 0) {
      await load(data.value?.page, true)
    }
  } catch (error) {
    actionError.value = errorText(error, t)
  } finally {
    busy.value = false
  }
}

watch(aiSocket.snapshot, (next, previous) => {
  if (!next) return
  if (next.runId && next.runId !== previous?.runId) dismissedRunId.value = null
  const terminal = ['COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED']
  const becameTerminal = Boolean(
    previous &&
      !terminal.includes(previous.status) &&
      terminal.includes(next.status),
  )
  if (next.counts.suggested > (previous?.counts.suggested ?? 0) || becameTerminal) {
    inboxChanged()
    scheduleRealtimeReload(becameTerminal)
  }
})

watch(
  [batchId, focusedReceipt, focusedType],
  () => {
    data.value = null
    active.value = null
    actionError.value = ''
    actionStatus.value = ''
    bulk.value = null
    filterBy(focusedType.value)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  clearTimeout(reloadTimer)
})
</script>

<template>
  <section class="monet-workspace monet-stack" :aria-label="t('nav.inbox')">
    <header class="monet-toolbar inbox-heading">
      <div>
        <h1>{{ t('nav.inbox') }}</h1>
        <p v-if="data" class="monet-muted monet-number">{{ t('inbox.openCount', displayTotal) }}</p>
      </div>
      <div class="monet-actions">
        <template v-if="batchId">
          <RouterLink class="monet-button" :to="{ name: 'receipt-batch', params: { jobId: batchId } }">{{ t('receipts.batch.backToReport') }}</RouterLink>
          <RouterLink class="monet-button" :to="{ name: 'inbox' }">{{ t('receipts.batch.allInbox') }}</RouterLink>
        </template>
        <button type="button" class="monet-button" :disabled="busy || loading" :aria-busy="loading" @click="load(data?.page)">
          <RefreshCw :size="18" aria-hidden="true" />{{ t('common.reload') }}
        </button>
      </div>
    </header>

    <div v-if="productTotal > 0 && isAlertInboxMode" class="monet-panel monet-toolbar mapping-banner" role="status">
      <span>{{ t('inbox.mappingBanner', { total: productTotal, suggested: aiSuggestionCount }) }}</span>
      <RouterLink class="monet-button monet-button--primary" :to="{ name: 'mapping' }">
        {{ t('inbox.mappingBannerCta') }}
      </RouterLink>
    </div>

    <p v-if="listError" class="monet-notice monet-notice--error" role="alert">{{ listError }}</p>
    <p v-if="actionError && !active && !confidenceDialog" class="monet-notice monet-notice--error" role="alert">{{ actionError }}</p>
    <p v-if="actionStatus" class="monet-notice monet-notice--success" role="status">{{ actionStatus }}</p>
    <AiCheckStatusPanel
      v-if="showLiveStatus"
      :snapshot="aiSocket.snapshot.value!"
      :connection-state="aiSocket.connectionState.value"
      @dismiss="dismissedRunId = aiSocket.snapshot.value?.runId ?? null"
    />
    <div v-if="bulk !== null" class="monet-notice monet-stack" :class="{ 'monet-notice--warning': bulk.some(entry => !entry.success) }" role="status">
      <p v-if="!bulk.length">{{ t('inbox.noMatchingSuggestions') }}</p>
      <template v-else>
        <strong>{{ t('inbox.bulkResults', {
          resolved: bulk.filter(entry => entry.success).length, failed: bulk.filter(entry => !entry.success).length,
        }) }}</strong>
        <ul class="monet-list" role="list">
          <li v-for="entry in bulk" :key="entry.id">
            {{ labels[entry.id] ?? (t('inbox.item') + ' ' + entry.id.slice(-8)) }} ·
            {{ entry.success ? t('inbox.resolved') : errorText({ code: entry.error }, t) }}
          </li>
        </ul>
      </template>
    </div>

    <div v-if="displayTotal > 0" class="monet-panel monet-stack">
      <div class="monet-actions inbox-tools">
        <UiSelect class="inbox-filter" :model-value="filter" :items="typeOptions" :label="t('inbox.filter')"
          :empty="t('inbox.allTypes')" :disabled="busy || loading" @update:model-value="filterBy" />
        <div class="monet-actions">
          <template v-if="!isAlertInboxMode">
            <button v-if="data?.aiReady && counts.UNKNOWN_PRODUCT" type="button" class="monet-button" :disabled="busy || loading" @click="checkInboxWithAi()">
              {{ t('inbox.checkInboxWithAi') }}
            </button>
            <button v-if="data?.aiReady && counts.AI_SUGGESTION" type="button" class="monet-button" :disabled="busy || loading" @click="checkInboxWithAi(true)">
              {{ t('inbox.refreshAiSuggestions') }}
            </button>
            <button v-if="counts.AI_SUGGESTION" type="button" class="monet-button" :disabled="busy || loading" @click="openConfidenceDialog">
              {{ t('inbox.acceptByConfidence') }}
            </button>
          </template>
          <button type="button" class="monet-button monet-button--primary"
            :disabled="busy || loading || !selected.length || Boolean(missingDecisions.length)" @click="resolveBulk()">
            {{ t('inbox.resolveSelected', { count: selected.length }) }}
          </button>
        </div>
      </div>
      <p v-if="missingDecisions.length" class="monet-muted">{{ t('inbox.prepareSelected') }}</p>
    </div>

    <p v-if="loading" class="monet-notice" role="status">{{ t('common.loading') }}</p>
    <div v-else-if="data && !displayTotal && !listError" class="monet-panel inbox-empty">
      <Inbox :size="24" aria-hidden="true" />
      <p>{{ t('inbox.empty') }}</p>
    </div>
    <p v-else-if="data && !items.length && !listError" class="monet-notice">{{ t('inbox.noItemsForType') }}</p>

    <label v-if="bulkItems.length" class="monet-check">
      <input type="checkbox" :checked="allSelected" :indeterminate.prop="Boolean(selected.length) && !allSelected"
        :disabled="busy || loading" @change="selected = ($event.target as HTMLInputElement).checked ? bulkItems.map(({ id }) => id) : []" />
      {{ t('inbox.selectPage') }}
    </label>

    <section v-for="group in groups" :key="group.type" :aria-labelledby="'inbox-' + group.type" class="monet-stack inbox-group">
      <div class="monet-actions">
        <h2 :id="'inbox-' + group.type">{{ t('inbox.types.' + group.type) }}</h2>
        <span class="monet-status monet-number">{{ counts[group.type] ?? 0 }}</span>
      </div>
      <ul class="monet-list" role="list">
        <li v-for="item in group.members" :key="item.id" class="inbox-row">
          <label v-if="!isClassification(item)" class="monet-check inbox-row__check">
            <input type="checkbox" :checked="selected.includes(item.id)" :disabled="busy || loading"
              @change="setSelected(item.id, ($event.target as HTMLInputElement).checked)" />
            <span class="monet-visually-hidden">{{ t('inbox.selectItem', { item: title(item) }) }}</span>
          </label>
          <div class="inbox-row__body">
            <h3>{{ title(item) }}</h3>
            <p v-if="item.context.occurredOn || item.context.totalAmount" class="monet-muted monet-number">
              {{ [item.context.name ? item.context.merchantName : null, item.context.occurredOn,
                item.context.totalAmount ? formatMoney(item.context.totalAmount, 'EUR', locale) : null].filter(Boolean).join(' · ') }}
            </p>
            <p v-if="suggestionSummary(item)" class="monet-muted">{{ suggestionSummary(item) }}</p>
            <p v-if="priceDetails(item) || failureDetails(item)">{{ priceDetails(item) ?? failureDetails(item) }}</p>
            <p v-if="prepared[item.id]" class="monet-notice--success">{{ t('inbox.prepared') }}</p>
          </div>
          <div class="monet-actions inbox-row__actions">
            <RouterLink v-if="item.context.receiptId" class="monet-button"
              :to="{ name: 'receipt', params: { id: item.context.originalReceiptId ?? item.context.receiptId } }">
              {{ t(item.context.originalReceiptId ? 'receipts.detail.openOriginal' : 'inbox.viewReceipt') }}
            </RouterLink>
            <button
              v-if="item.type === 'AI_SUGGESTION' && item.context.suggestedProductName"
              type="button"
              class="monet-button monet-button--primary"
              :disabled="busy || loading"
              @click="quickApprove(item)"
            >
              {{ t('inbox.approve') }}
            </button>
            <button type="button" class="monet-button" :disabled="busy || loading" @click="open(item)">{{ t('inbox.review') }}</button>
          </div>
        </li>
      </ul>
    </section>
    <UiPagination v-if="data" :page="data.page" :pages="data.totalPages" :label="t('nav.inbox')" :disabled="busy || loading" @change="load" />
  </section>

  <ReceiptClassificationPanel v-if="active && isClassification(active)" :key="active.id" :item-id="active.entityId"
    @skipped="active = null" @saved="active = null; actionStatus = t('inbox.resolved'); load(data?.page)" />
  <InboxDecisionDialog v-else-if="active" :key="active.id" :item="active" :busy="busy" :error="actionError"
    @close="active = null" @resolve="decide" @dismiss="decide()" @prepare="prepare" />

  <UiDialog v-model="confidenceDialog" :title="t('inbox.acceptByConfidence')" placement="editor" :busy="busy">
    <form class="monet-form" @submit.prevent="threshold !== null && resolveBulk(threshold)">
      <UiInput v-model="minimumConfidence" inputmode="decimal" :label="t('inbox.minimumConfidence')" :disabled="busy" />
      <p v-if="actionError" class="monet-notice monet-notice--error" role="alert">{{ actionError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="busy" @click="confidenceDialog = false">{{ t('common.cancel') }}</button>
        <button type="submit" class="monet-button monet-button--primary" :disabled="busy || threshold === null" :aria-busy="busy">
          {{ t('inbox.acceptMatching') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>

<style scoped>
.inbox-heading { margin: 0; }
.inbox-tools { justify-content: space-between; align-items: end; }
.inbox-filter { flex: 1 1 13rem; max-width: 24rem; }
.inbox-empty { display: flex; gap: 0.75rem; align-items: center; }
.inbox-group { gap: 0.5rem; }
.inbox-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
.inbox-row__check { min-width: var(--monet-touch); justify-content: center; }
.inbox-row__body { flex: 1 1 12rem; min-width: 0; }
.inbox-row__body h3 { font-size: 1rem; }
.inbox-row__actions { margin-inline-start: auto; }
</style>
