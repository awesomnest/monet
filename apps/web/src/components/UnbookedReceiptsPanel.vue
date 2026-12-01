<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { UNBOOKED_RECEIPT_STATUSES, type LookupStatus, type Page, type Receipt } from '@/api/types'
import ReceiptStatus from '@/components/ReceiptStatus.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPagination from '@/components/ui/UiPagination.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'

const emit = defineEmits<{ count: [total: number] }>()

const { t, locale } = useI18n()
const route = useRoute()
const router = useRouter()

const items = ref<Receipt[]>([])
const total = ref(0)
const page = computed(() => {
  const value = Number(route.query.page)
  return Number.isSafeInteger(value) && value > 0 ? value : 1
})
const pageSize = 25
const loading = ref(false)
const error = ref('')
const lookup = ref<LookupStatus | null>(null)
let listRequest = 0
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))
const queryString = (value: unknown) => typeof value === 'string' ? value : ''

function readFilters() {
  return {
    status: UNBOOKED_RECEIPT_STATUSES.find((value) => value === route.query.status) ?? null,
    merchant: queryString(route.query.merchant),
    from: queryString(route.query.from),
    to: queryString(route.query.to),
  }
}

const filters = ref(readFilters())
watch(() => route.query, () => { filters.value = readFilters() })

function applyFilters(): void {
  const { status, merchant, from, to } = filters.value
  void router.replace({
    query: {
      tab: 'unbooked',
      status: status ?? undefined,
      merchant: merchant.trim() || undefined,
      from: from || undefined,
      to: to || undefined,
    },
  })
}

function changePage(value: number): void {
  void router.push({ query: { ...route.query, tab: 'unbooked', page: value > 1 ? String(value) : undefined } })
}

const activeFilters = computed(() => readFilters())
const hasActiveFilters = computed(() => {
  const { status, merchant, from, to } = activeFilters.value
  return Boolean(status || merchant.trim() || from || to)
})

const listQuery = computed(() => {
  const { status, merchant, from, to } = activeFilters.value
  const query = new URLSearchParams({
    unbooked: 'true',
    page: String(page.value),
    pageSize: String(pageSize),
  })
  if (status) query.set('status', status)
  if (merchant.trim()) query.set('merchant', merchant.trim())
  if (from) query.set('from', from)
  if (to) query.set('to', to)
  return query.toString()
})

const amount = (item: Receipt) =>
  item.totalAmount ? formatMoney(item.totalAmount, item.currency ?? 'EUR', locale.value) : t('common.none')

async function loadList(): Promise<void> {
  const request = ++listRequest
  loading.value = true
  error.value = ''
  try {
    const res = await api<Page<Receipt>>('GET', '/receipts?' + listQuery.value)
    if (request !== listRequest) return
    items.value = res.items
    total.value = res.total
    if (!hasActiveFilters.value) emit('count', res.total)
    if (page.value > pageCount.value) {
      await router.replace({
        query: { ...route.query, tab: 'unbooked', page: pageCount.value > 1 ? String(pageCount.value) : undefined },
      })
    }
  } catch (e) {
    if (request === listRequest) error.value = errorText(e, t)
  } finally {
    if (request === listRequest) loading.value = false
  }
}

async function loadLookup(): Promise<void> {
  try {
    lookup.value = await api<LookupStatus>('GET', '/receipts/lookup-status')
  } catch {
    lookup.value = null
  }
}

watch(listQuery, () => { void loadList() }, { immediate: true })
onMounted(loadLookup)
</script>

<template>
  <section class="monet-stack" :aria-label="t('transactions.unbookedTab')">
    <p v-if="lookup?.paused" class="monet-notice monet-notice--warning" role="status">{{ t('receipts.paused') }}</p>
    <div v-if="error" class="monet-notice monet-notice--error" role="alert">
      {{ error }}
      <button type="button" class="monet-button" @click="loadList">{{ t('common.reload') }}</button>
    </div>

    <form class="monet-form monet-panel" :aria-label="t('transactions.filters')" @submit.prevent="applyFilters">
      <div class="monet-form__grid">
        <UiSelect v-model="filters.status" :label="t('receipts.filterStatus')" :empty="t('receipts.filterAll')"
          :items="UNBOOKED_RECEIPT_STATUSES.map((value) => ({ title: t('receipts.statuses.' + value), value }))" />
        <UiInput v-model="filters.merchant" :label="t('receipts.filterMerchant')" type="search" maxlength="100" />
        <UiInput v-model="filters.from" :label="t('receipts.filterFrom')" type="date" />
        <UiInput v-model="filters.to" :label="t('receipts.filterTo')" type="date" />
      </div>
      <div class="monet-actions">
        <button type="submit" class="monet-button">{{ t('reporting.apply') }}</button>
      </div>
    </form>

    <section class="receipt-list" :aria-busy="loading">
      <p v-if="loading" class="monet-notice" role="status">{{ t('common.loading') }}</p>
      <p v-else-if="!items.length && !error" class="monet-notice">{{ t('transactions.unbookedEmpty') }}</p>
      <template v-if="items.length">
        <table class="receipt-table">
          <caption class="monet-visually-hidden">{{ t('transactions.unbookedTab') }}</caption>
          <thead>
            <tr>
              <th scope="col">{{ t('receipts.date') }}</th>
              <th scope="col">{{ t('receipts.merchant') }}</th>
              <th scope="col">{{ t('receipts.status') }}</th>
              <th scope="col">{{ t('receipts.amount') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in items" :key="item.id">
              <td class="monet-number">{{ item.occurredOn ?? t('common.none') }}</td>
              <td>
                <RouterLink class="receipt-link" :to="{ name: 'receipt', params: { id: item.id }, query: { ...route.query, tab: 'unbooked' } }">
                  {{ item.merchantName ?? t('inbox.viewReceipt') }}
                </RouterLink>
              </td>
              <td><ReceiptStatus :status="item.status" /></td>
              <td class="monet-number">{{ amount(item) }}</td>
            </tr>
          </tbody>
        </table>
        <ul class="monet-list receipt-phone-list" role="list">
          <li v-for="item in items" :key="item.id">
            <div class="receipt-phone-title">
              <RouterLink class="receipt-link" :to="{ name: 'receipt', params: { id: item.id }, query: { ...route.query, tab: 'unbooked' } }">
                {{ item.merchantName ?? t('inbox.viewReceipt') }}
              </RouterLink>
              <strong class="monet-number">{{ amount(item) }}</strong>
            </div>
            <div class="monet-actions">
              <ReceiptStatus :status="item.status" />
              <small class="monet-muted monet-number">{{ item.occurredOn ?? t('common.none') }}</small>
            </div>
          </li>
        </ul>
      </template>
      <UiPagination :page="page" :pages="pageCount" :label="t('transactions.unbookedTab')" :disabled="loading" @change="changePage" />
    </section>
    <p class="monet-muted monet-number">
      {{ t('receipts.total', { n: total }) }}<template v-if="lookup"> · {{ t('receipts.usage', { used: lookup.usedToday, cap: lookup.dailyCap }) }}</template>
    </p>
  </section>
</template>

<style scoped>
.receipt-list { background: var(--monet-surface); border: 1px solid var(--monet-divider); }
.receipt-table { width: 100%; table-layout: fixed; border-collapse: collapse; }
.receipt-table :is(th, td) { padding: 0.5rem 0.75rem; border-block-end: 1px solid var(--monet-divider); text-align: start; }
.receipt-table th { background: var(--monet-rail); }
.receipt-table :is(th, td):last-child { text-align: end; }
.receipt-link { display: inline-flex; min-height: var(--monet-touch); align-items: center; color: var(--monet-accent); text-decoration: underline; }
.receipt-link:focus-visible { outline: 2px solid var(--monet-focus); outline-offset: 2px; }
.receipt-phone-list { display: none; }
.receipt-phone-title { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
@media (max-width: 959px) {
  .receipt-table { display: none; }
  .receipt-phone-list { display: block; border: 0; }
}
</style>
