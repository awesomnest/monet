<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronLeft, ChevronRight, Layers, List, Pencil, RefreshCw, Sparkles, Trash2, X } from '@lucide/vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import AiCheckStatusPanel from '@/components/AiCheckStatusPanel.vue'
import ReceiptClassificationPanel from '@/components/ReceiptClassificationPanel.vue'
import { api } from '@/api/client'
import type {
  AiInboxCheckResult,
  InboxBulkResult,
  InboxItem,
  InboxPage,
  ItemMappingRecord,
} from '@/api/types'
import { useAiCheckSocket } from '@/composables/useAiCheckSocket'
import { errorText } from '@/utils/errors'
import { inboxChanged } from '@/utils/inboxUpdates'
import { formatMoney } from '@/utils/money'

type MappingTab = 'ai' | 'manual' | 'rules'
type GroupMode = 'product' | 'receipt'
type LayoutMode = 'focus' | 'list'

interface MappingGroup {
  key: string
  title: string
  items: InboxItem[]
  receiptId: string | null
  merchants: string[]
  occurredOn: string | null
  receiptTotal: string | null
  suggestedProductName: string | null
  suggestedVariantName: string | null
  suggestedCategory: string | null
  suggestedConfidence: number | null
}

const { t, locale } = useI18n()
const aiSocket = useAiCheckSocket()

const tab = ref<MappingTab>('ai')
const groupMode = ref<GroupMode>('product')
const layoutMode = ref<LayoutMode>(
  typeof window !== 'undefined' && window.innerWidth < 768 ? 'focus' : 'list',
)
const focusIndex = ref(0)

const loading = ref(false)
const busy = ref(false)
const error = ref('')
const status = ref('')
const bulkResults = ref<InboxBulkResult[] | null>(null)
const activeItem = ref<InboxItem | null>(null)
const confidenceDialog = ref(false)
const minimumConfidence = ref('90')
const dismissedRunId = ref<string | null>(null)

const aiItems = ref<InboxItem[]>([])
const manualItems = ref<InboxItem[]>([])
const recentRules = ref<ItemMappingRecord[]>([])
const counts = ref<{ aiReady: number; manual: number }>({ aiReady: 0, manual: 0 })
const aiReady = ref(false)

let loadSeq = 0
let reloadTimer: ReturnType<typeof setTimeout> | undefined

const showLiveStatus = computed(() =>
  Boolean(
    aiSocket.snapshot.value &&
      aiSocket.snapshot.value.status !== 'IDLE' &&
      aiSocket.snapshot.value.counts.total > 0 &&
      aiSocket.snapshot.value.runId !== dismissedRunId.value,
  ),
)

const threshold = computed(() => {
  const raw = String(minimumConfidence.value).trim().replace(',', '.')
  const pct = Number(raw)
  return raw && Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct / 100 : null
})

function localizedCategory(item: InboxItem): string | null {
  return locale.value === 'sk'
    ? (item.context.suggestedCategoryNameSk ?? item.context.suggestedCategoryNameEn)
    : (item.context.suggestedCategoryNameEn ?? item.context.suggestedCategoryNameSk)
}

function localizedRuleCategory(rule: ItemMappingRecord): string | null {
  const cat = rule.product.category
  if (!cat) return null
  return locale.value === 'sk' ? (cat.nameSk ?? cat.nameEn) : (cat.nameEn ?? cat.nameSk)
}

function buildGroups(items: InboxItem[], mode: GroupMode): MappingGroup[] {
  const buckets = new Map<string, InboxItem[]>()
  for (const item of items) {
    const key =
      mode === 'receipt'
        ? `receipt:${item.context.receiptId ?? item.id}`
        : `prod:${item.context.normalizedGroupKey ?? (item.context.name ?? item.id).trim().toLowerCase()}\0${item.context.suggestedProductName ?? ''}\0${item.context.suggestedVariantName ?? ''}`
    const list = buckets.get(key)
    if (list) list.push(item)
    else buckets.set(key, [item])
  }
  return [...buckets.entries()].map(([key, members]) => {
    const first = members[0]!
    const merchants = [...new Set(members.map((m) => m.context.merchantName).filter((v): v is string => Boolean(v)))]
    return {
      key,
      title:
        mode === 'receipt'
          ? (first.context.merchantName ?? t('inbox.types.AI_SUGGESTION'))
          : (first.context.name ?? first.context.merchantName ?? t('inbox.types.' + first.type)),
      items: members,
      receiptId: first.context.receiptId,
      merchants,
      occurredOn: first.context.occurredOn,
      receiptTotal: first.context.totalAmount,
      suggestedProductName: first.context.suggestedProductName,
      suggestedVariantName:
        first.context.suggestedVariantName && first.context.suggestedVariantName !== first.context.suggestedProductName
          ? first.context.suggestedVariantName
          : null,
      suggestedCategory: localizedCategory(first),
      suggestedConfidence: first.context.suggestedConfidence,
    }
  })
}

const activeGroups = computed(() => {
  if (tab.value === 'ai') return buildGroups(aiItems.value, groupMode.value)
  if (tab.value === 'manual') return buildGroups(manualItems.value, groupMode.value)
  return []
})

const currentFocusGroup = computed<MappingGroup | null>(() => {
  const list = activeGroups.value
  if (!list.length) return null
  const idx = Math.max(0, Math.min(focusIndex.value, list.length - 1))
  return list[idx] ?? null
})

watch(activeGroups, (next) => {
  if (!next.length) focusIndex.value = 0
  else if (focusIndex.value >= next.length) focusIndex.value = next.length - 1
})

watch([tab, groupMode], () => {
  focusIndex.value = 0
})

async function load(silent = false): Promise<void> {
  const req = ++loadSeq
  if (!silent) loading.value = true
  error.value = ''
  try {
    const [aiPage, manualPage, rules] = await Promise.all([
      api<InboxPage>('GET', '/inbox?status=OPEN&type=AI_SUGGESTION&page=1&pageSize=100'),
      api<InboxPage>('GET', '/inbox?status=OPEN&type=UNKNOWN_PRODUCT&page=1&pageSize=100'),
      api<ItemMappingRecord[]>('GET', '/item-mappings?recent=1&limit=50'),
    ])
    if (req !== loadSeq) return
    aiItems.value = aiPage.items
    manualItems.value = manualPage.items
    recentRules.value = rules
    aiReady.value = Boolean(aiPage.aiReady || manualPage.aiReady)
    counts.value = {
      aiReady: aiPage.counts.AI_SUGGESTION ?? aiPage.items.length,
      manual: manualPage.counts.UNKNOWN_PRODUCT ?? manualPage.items.length,
    }
    if (aiReady.value) aiSocket.connect()
  } catch (failure) {
    if (!silent && req === loadSeq) error.value = errorText(failure, t)
  } finally {
    if (!silent && req === loadSeq) loading.value = false
  }
}

function scheduleRealtimeReload(immediate = false): void {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    reloadTimer = undefined
    void load(true)
  }, immediate ? 0 : 400)
}

async function approveItems(items: InboxItem[]): Promise<void> {
  if (!items.length || busy.value) return
  busy.value = true
  error.value = ''
  status.value = ''
  bulkResults.value = null
  try {
    if (items.length === 1) {
      await api('POST', `/inbox/${items[0]!.id}/resolve`, {})
      status.value = t('inbox.resolved')
    } else {
      const ids = items.map((item) => item.id).slice(0, 100)
      const result = await api<InboxBulkResult[]>('POST', '/inbox/bulk-resolve', { ids })
      bulkResults.value = result
    }
    inboxChanged()
    await load(true)
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

async function dismissItems(items: InboxItem[]): Promise<void> {
  if (!items.length || busy.value) return
  busy.value = true
  error.value = ''
  status.value = ''
  bulkResults.value = null
  try {
    if (items.length === 1) {
      await api('POST', `/inbox/${items[0]!.id}/dismiss`)
      status.value = t('inbox.dismissed')
    } else {
      const ids = items.map((item) => item.id).slice(0, 100)
      await api('POST', '/inbox/bulk-dismiss', { ids })
      status.value = t('inbox.dismissed')
    }
    inboxChanged()
    await load(true)
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

async function resolveByConfidence(): Promise<void> {
  if (busy.value || threshold.value === null) return
  busy.value = true
  error.value = ''
  status.value = ''
  bulkResults.value = null
  try {
    const result = await api<InboxBulkResult[]>('POST', '/inbox/bulk-resolve', {
      minimumConfidence: threshold.value,
    })
    bulkResults.value = result
    confidenceDialog.value = false
    inboxChanged()
    await load(true)
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

async function triggerAi(includeOpenSuggestions = false): Promise<void> {
  if (busy.value || loading.value) return
  busy.value = true
  error.value = ''
  status.value = ''
  bulkResults.value = null
  dismissedRunId.value = null
  aiSocket.connect()
  try {
    const result = includeOpenSuggestions
      ? await api<AiInboxCheckResult>('POST', '/inbox/ai-check', { includeOpenSuggestions: true })
      : await api<AiInboxCheckResult>('POST', '/inbox/ai-check')
    status.value = result.queued > 0
      ? t('inbox.aiCheckQueued', { count: result.queued })
      : t('inbox.aiCheckEmpty')
    if (includeOpenSuggestions && result.queued > 0) {
      await load(true)
    }
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

async function deleteRule(rule: ItemMappingRecord): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  status.value = ''
  try {
    await api('DELETE', `/item-mappings/${rule.id}`)
    status.value = t('inbox.mapping.ruleRemoved')
    await load(true)
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

watch(aiSocket.snapshot, (next, previous) => {
  if (!next) return
  if (next.runId && next.runId !== previous?.runId) dismissedRunId.value = null
  const terminal = ['COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED']
  const becameTerminal = Boolean(
    previous && !terminal.includes(previous.status) && terminal.includes(next.status),
  )
  if (next.counts.suggested > (previous?.counts.suggested ?? 0) || becameTerminal) {
    inboxChanged()
    scheduleRealtimeReload(becameTerminal)
  }
})

void load()

onBeforeUnmount(() => {
  clearTimeout(reloadTimer)
})
</script>

<template>
  <section class="monet-workspace monet-stack" :aria-label="t('nav.mapping')">
    <header class="monet-toolbar mapping-heading">
      <div>
        <h1>{{ t('nav.mapping') }}</h1>
        <p class="monet-muted">{{ t('inbox.mapping.subtitle') }}</p>
      </div>
      <div class="monet-actions">
        <RouterLink class="monet-button" :to="{ name: 'inbox' }">{{ t('inbox.mapping.backToInbox') }}</RouterLink>
        <RouterLink class="monet-button monet-button--quiet" :to="{ name: 'settings-ai' }">
          {{ t('inbox.mapping.aiSettingsLink') }}
        </RouterLink>
        <button type="button" class="monet-button" :disabled="busy || loading" :aria-busy="loading" @click="load()">
          <RefreshCw :size="18" aria-hidden="true" />{{ t('common.reload') }}
        </button>
      </div>
    </header>

    <div v-if="aiReady" class="monet-actions">
      <button
        v-if="counts.manual > 0"
        type="button"
        class="monet-button monet-button--primary"
        :disabled="busy || loading"
        @click="triggerAi(false)"
      >
        <Sparkles :size="16" aria-hidden="true" />{{ t('inbox.checkInboxWithAi') }}
      </button>
      <button
        v-if="counts.aiReady > 0"
        type="button"
        class="monet-button"
        :disabled="busy || loading"
        @click="triggerAi(true)"
      >
        {{ t('inbox.refreshAiSuggestions') }}
      </button>
      <button
        v-if="counts.aiReady > 0"
        type="button"
        class="monet-button"
        :disabled="busy || loading"
        @click="error = ''; confidenceDialog = true"
      >
        {{ t('inbox.acceptByConfidence') }}
      </button>
    </div>

    <UiDialog v-model="confidenceDialog" :title="t('inbox.acceptByConfidence')" :busy="busy" placement="editor">
      <form class="monet-form" @submit.prevent="resolveByConfidence()">
        <UiInput
          v-model="minimumConfidence"
          :label="t('inbox.minimumConfidence')"
          inputmode="decimal"
          :disabled="busy"
        />
        <footer class="monet-form__footer">
          <button type="button" class="monet-button" :disabled="busy" @click="confidenceDialog = false">
            {{ t('common.cancel') }}
          </button>
          <button type="submit" class="monet-button monet-button--primary" :disabled="busy || threshold === null">
            {{ t('inbox.acceptMatching') }}
          </button>
        </footer>
      </form>
    </UiDialog>

    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
    <p v-if="status" class="monet-notice monet-notice--success" role="status">{{ status }}</p>

    <AiCheckStatusPanel
      v-if="showLiveStatus"
      :snapshot="aiSocket.snapshot.value!"
      :connection-state="aiSocket.connectionState.value"
      @dismiss="dismissedRunId = aiSocket.snapshot.value?.runId ?? null"
    />

    <div
      v-if="bulkResults !== null"
      class="monet-notice monet-stack"
      :class="{ 'monet-notice--warning': bulkResults.some((entry) => !entry.success) }"
      role="status"
    >
      <p v-if="!bulkResults.length">{{ t('inbox.noMatchingSuggestions') }}</p>
      <strong v-else>
        {{
          t('inbox.bulkResults', {
            resolved: bulkResults.filter((entry) => entry.success).length,
            failed: bulkResults.filter((entry) => !entry.success).length,
          })
        }}
      </strong>
    </div>

    <div class="mapping-tabs" role="tablist" :aria-label="t('nav.mapping')">
      <button
        type="button"
        role="tab"
        class="monet-button"
        :class="{ 'monet-button--primary': tab === 'ai' }"
        :aria-selected="tab === 'ai'"
        @click="tab = 'ai'"
      >
        {{ t('inbox.mapping.tabs.aiReady', { count: counts.aiReady }) }}
      </button>
      <button
        type="button"
        role="tab"
        class="monet-button"
        :class="{ 'monet-button--primary': tab === 'manual' }"
        :aria-selected="tab === 'manual'"
        @click="tab = 'manual'"
      >
        {{ t('inbox.mapping.tabs.needsManual', { count: counts.manual }) }}
      </button>
      <button
        type="button"
        role="tab"
        class="monet-button"
        :class="{ 'monet-button--primary': tab === 'rules' }"
        :aria-selected="tab === 'rules'"
        @click="tab = 'rules'"
      >
        {{ t('inbox.mapping.tabs.recentRules', { count: recentRules.length }) }}
      </button>
    </div>

    <div v-if="tab !== 'rules'" class="monet-toolbar mapping-controls">
      <div class="monet-actions" role="group" :aria-label="t('inbox.mapping.groupByLabel')">
        <button
          type="button"
          class="monet-button"
          :class="{ 'monet-button--primary': groupMode === 'product' }"
          :aria-pressed="groupMode === 'product'"
          @click="groupMode = 'product'"
        >
          <Layers :size="16" aria-hidden="true" />{{ t('inbox.mapping.groupByProduct') }}
        </button>
        <button
          type="button"
          class="monet-button"
          :class="{ 'monet-button--primary': groupMode === 'receipt' }"
          :aria-pressed="groupMode === 'receipt'"
          @click="groupMode = 'receipt'"
        >
          {{ t('inbox.mapping.groupByReceipt') }}
        </button>
      </div>
      <div class="monet-actions" role="group" :aria-label="t('inbox.mapping.viewModeLabel')">
        <button
          type="button"
          class="monet-button"
          :class="{ 'monet-button--primary': layoutMode === 'focus' }"
          :aria-pressed="layoutMode === 'focus'"
          @click="layoutMode = 'focus'"
        >
          {{ t('inbox.mapping.viewFocus') }}
        </button>
        <button
          type="button"
          class="monet-button"
          :class="{ 'monet-button--primary': layoutMode === 'list' }"
          :aria-pressed="layoutMode === 'list'"
          @click="layoutMode = 'list'"
        >
          <List :size="16" aria-hidden="true" />{{ t('inbox.mapping.viewList') }}
        </button>
      </div>
    </div>

    <template v-if="tab === 'ai' || tab === 'manual'">
      <p v-if="!activeGroups.length && !loading" class="monet-notice">
        {{ t(tab === 'ai' ? 'inbox.mapping.emptyAiReady' : 'inbox.mapping.emptyManual') }}
      </p>

      <article v-else-if="layoutMode === 'focus' && currentFocusGroup" class="monet-panel monet-stack focus-card">
        <header class="monet-toolbar focus-card__header">
          <span class="monet-status monet-number">
            {{ t('inbox.mapping.focusProgress', { current: focusIndex + 1, total: activeGroups.length }) }}
          </span>
          <div class="monet-actions">
            <button
              type="button"
              class="monet-icon-button"
              :disabled="focusIndex === 0"
              :aria-label="t('inbox.mapping.prevCard')"
              @click="focusIndex = Math.max(0, focusIndex - 1)"
            >
              <ChevronLeft :size="18" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="monet-icon-button"
              :disabled="focusIndex >= activeGroups.length - 1"
              :aria-label="t('inbox.mapping.nextCard')"
              @click="focusIndex = Math.min(activeGroups.length - 1, focusIndex + 1)"
            >
              <ChevronRight :size="18" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div class="monet-stack">
          <h2 class="focus-card__title">{{ currentFocusGroup.title }}</h2>
          <p class="monet-muted monet-number">
            {{
              [
                currentFocusGroup.merchants.join(', '),
                currentFocusGroup.occurredOn,
                currentFocusGroup.receiptTotal ? formatMoney(currentFocusGroup.receiptTotal, 'EUR', locale) : null,
                t('inbox.mapping.receiptCount', { count: currentFocusGroup.items.length }, currentFocusGroup.items.length),
              ]
                .filter(Boolean)
                .join(' · ')
            }}
          </p>
        </div>

        <dl v-if="tab === 'ai' && groupMode === 'product' && currentFocusGroup.suggestedProductName" class="focus-card__proposal">
          <div>
            <dt>{{ t('inbox.mapping.productLabel') }}</dt>
            <dd><strong>{{ currentFocusGroup.suggestedProductName }}</strong></dd>
          </div>
          <div>
            <dt>{{ t('inbox.mapping.variantLabel') }}</dt>
            <dd>{{ currentFocusGroup.suggestedVariantName ?? t('common.none') }}</dd>
          </div>
          <div>
            <dt>{{ t('inbox.mapping.categoryLabel') }}</dt>
            <dd>{{ currentFocusGroup.suggestedCategory ?? t('common.none') }}</dd>
          </div>
          <div v-if="typeof currentFocusGroup.suggestedConfidence === 'number'">
            <dt>{{ t('inbox.mapping.confidenceLabel') }}</dt>
            <dd class="monet-number">{{ Math.round(currentFocusGroup.suggestedConfidence * 100) }}%</dd>
          </div>
        </dl>

        <ul v-if="groupMode === 'receipt' || currentFocusGroup.items.length > 1" class="monet-list" role="list">
          <li v-for="member in currentFocusGroup.items" :key="member.id" class="monet-toolbar mapping-member">
            <div>
              <strong>{{ member.context.name }}</strong>
              <p class="monet-muted monet-number">
                {{
                  [
                    member.context.merchantName,
                    member.context.occurredOn,
                    member.context.lineTotalPrice ? formatMoney(member.context.lineTotalPrice, 'EUR', locale) : null,
                    member.context.suggestedProductName,
                    member.context.suggestedConfidence != null
                      ? `${Math.round(member.context.suggestedConfidence * 100)}%`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                }}
              </p>
            </div>
            <div class="monet-actions">
              <button
                v-if="tab === 'ai'"
                type="button"
                class="monet-button"
                :disabled="busy"
                @click="approveItems([member])"
              >
                {{ t('inbox.approve') }}
              </button>
              <button type="button" class="monet-button" :disabled="busy" @click="activeItem = member">
                {{ t('common.edit') }}
              </button>
            </div>
          </li>
        </ul>

        <footer class="focus-card__actions">
          <template v-if="tab === 'ai'">
            <button
              type="button"
              class="monet-button monet-button--danger focus-action-btn"
              :disabled="busy"
              @click="dismissItems(currentFocusGroup.items)"
            >
              <X :size="18" aria-hidden="true" />
              {{
                currentFocusGroup.items.length > 1
                  ? t('inbox.mapping.dismissAll', { count: currentFocusGroup.items.length })
                  : t('inbox.reject')
              }}
            </button>
            <button
              type="button"
              class="monet-button focus-action-btn"
              :disabled="busy"
              @click="activeItem = currentFocusGroup.items[0]!"
            >
              <Pencil :size="18" aria-hidden="true" />{{ t('common.edit') }}
            </button>
            <button
              type="button"
              class="monet-button monet-button--primary focus-action-btn"
              :disabled="busy"
              @click="approveItems(currentFocusGroup.items)"
            >
              <Check :size="18" aria-hidden="true" />
              {{
                currentFocusGroup.items.length > 1
                  ? t('inbox.mapping.approveAll', { count: currentFocusGroup.items.length })
                  : t('inbox.approve')
              }}
            </button>
          </template>
          <template v-else>
            <button
              v-if="aiReady"
              type="button"
              class="monet-button focus-action-btn"
              :disabled="busy"
              @click="triggerAi(false)"
            >
              <Sparkles :size="18" aria-hidden="true" />{{ t('inbox.mapping.askAi') }}
            </button>
            <button
              type="button"
              class="monet-button monet-button--primary focus-action-btn"
              :disabled="busy"
              @click="activeItem = currentFocusGroup.items[0]!"
            >
              {{ t('inbox.mapping.matchProduct') }}
            </button>
          </template>
        </footer>
      </article>

      <ul v-else class="monet-list" role="list">
        <li v-for="group in activeGroups" :key="group.key" class="monet-panel monet-stack mapping-group-row">
          <div class="monet-toolbar">
            <div>
              <h2>{{ group.title }}</h2>
              <p class="monet-muted monet-number">
                {{
                  [
                    group.merchants.join(', '),
                    group.occurredOn,
                    group.receiptTotal ? formatMoney(group.receiptTotal, 'EUR', locale) : null,
                    t('inbox.mapping.receiptCount', { count: group.items.length }, group.items.length),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                }}
              </p>
              <p v-if="tab === 'ai' && groupMode === 'product' && group.suggestedProductName" class="mapping-proposal">
                {{
                  [
                    group.suggestedProductName,
                    group.suggestedVariantName,
                    group.suggestedCategory,
                    group.suggestedConfidence != null ? `${Math.round(group.suggestedConfidence * 100)}%` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                }}
              </p>
            </div>
            <div class="monet-actions">
              <RouterLink
                v-if="group.receiptId"
                class="monet-button monet-button--quiet"
                :to="{ name: 'receipt', params: { id: group.receiptId } }"
              >
                {{ t('inbox.viewReceipt') }}
              </RouterLink>
              <template v-if="tab === 'ai'">
                <button
                  type="button"
                  class="monet-button monet-button--primary"
                  :disabled="busy"
                  @click="approveItems(group.items)"
                >
                  {{
                    group.items.length > 1
                      ? t('inbox.mapping.approveAll', { count: group.items.length })
                      : t('inbox.approve')
                  }}
                </button>
                <button type="button" class="monet-button" :disabled="busy" @click="activeItem = group.items[0]!">
                  {{ t('common.edit') }}
                </button>
                <button
                  type="button"
                  class="monet-button monet-button--quiet"
                  :disabled="busy"
                  @click="dismissItems(group.items)"
                >
                  {{
                    group.items.length > 1
                      ? t('inbox.mapping.dismissAll', { count: group.items.length })
                      : t('inbox.reject')
                  }}
                </button>
              </template>
              <button
                v-else
                type="button"
                class="monet-button monet-button--primary"
                :disabled="busy"
                @click="activeItem = group.items[0]!"
              >
                {{ t('inbox.mapping.matchProduct') }}
              </button>
            </div>
          </div>

          <ul v-if="groupMode === 'receipt'" class="monet-list" role="list">
            <li v-for="member in group.items" :key="member.id" class="monet-toolbar mapping-member">
              <div>
                <strong>{{ member.context.name }}</strong>
                <p class="monet-muted monet-number">
                  {{
                    [
                      member.context.lineTotalPrice ? formatMoney(member.context.lineTotalPrice, 'EUR', locale) : null,
                      member.context.suggestedProductName,
                      member.context.suggestedVariantName,
                      localizedCategory(member),
                      member.context.suggestedConfidence != null
                        ? `${Math.round(member.context.suggestedConfidence * 100)}%`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  }}
                </p>
              </div>
              <div class="monet-actions">
                <button
                  v-if="tab === 'ai'"
                  type="button"
                  class="monet-button"
                  :disabled="busy"
                  @click="approveItems([member])"
                >
                  {{ t('inbox.approve') }}
                </button>
                <button type="button" class="monet-button" :disabled="busy" @click="activeItem = member">
                  {{ t(tab === 'ai' ? 'common.edit' : 'inbox.mapping.matchProduct') }}
                </button>
              </div>
            </li>
          </ul>
        </li>
      </ul>
    </template>

    <template v-else>
      <p v-if="!recentRules.length && !loading" class="monet-notice">{{ t('inbox.mapping.emptyRules') }}</p>
      <ul v-else class="monet-list" role="list">
        <li v-for="rule in recentRules" :key="rule.id" class="monet-panel monet-toolbar mapping-group-row">
          <div>
            <strong>{{ rule.normalizedName }}</strong>
            <p class="monet-muted">
              {{
                [
                  rule.product.name,
                  rule.productVariant?.name,
                  localizedRuleCategory(rule),
                  rule.merchant?.name ?? t('inbox.mapping.ruleAllShops'),
                ]
                  .filter(Boolean)
                  .join(' · ')
              }}
            </p>
          </div>
          <div class="monet-actions">
            <span class="monet-status">{{ t(`inbox.mapping.ruleSources.${rule.source}`) }}</span>
            <button
              type="button"
              class="monet-button monet-button--quiet"
              :disabled="busy"
              :aria-label="t('inbox.mapping.ruleRemove')"
              @click="deleteRule(rule)"
            >
              <Trash2 :size="16" aria-hidden="true" />{{ t('common.delete') }}
            </button>
          </div>
        </li>
      </ul>
    </template>

    <ReceiptClassificationPanel
      v-if="activeItem"
      :key="activeItem.id"
      :item-id="activeItem.entityId"
      @skipped="activeItem = null"
      @saved="activeItem = null; status = t('inbox.resolved'); void load(true)"
    />
  </section>
</template>

<style scoped>
.mapping-heading { margin: 0; }
.mapping-tabs { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.mapping-controls { margin: 0; }
.focus-card { border-inline-start: 3px solid var(--monet-signal); }
.focus-card__header { margin: 0; }
.focus-card__title { margin: 0; font-size: 1.35rem; }
.focus-card__proposal {
  display: grid;
  gap: 0.75rem;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  margin: 0;
  padding: 0.75rem;
  background: var(--monet-surface-subtle, var(--monet-canvas));
  border: 1px solid var(--monet-control-border);
}
.focus-card__proposal dt { font-size: 0.8rem; color: var(--monet-text-muted); }
.focus-card__proposal dd { margin: 0.15rem 0 0; }
.focus-card__actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)); gap: 0.5rem; }
.focus-action-btn { min-height: 48px; justify-content: center; }
.mapping-group-row h2 { margin: 0; font-size: 1.05rem; }
.mapping-proposal { font-weight: 500; }
.mapping-member { padding-block-start: 0.5rem; border-block-start: 1px solid var(--monet-control-border); }
</style>
