<script setup lang="ts">
import { Download, SlidersHorizontal } from '@lucide/vue'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { api, apiCsv } from '@/api/client'
import { BREAKDOWNS, type Breakdown, type ComparisonGrouping, type MonthComparison as ComparisonData, type ReportData, type ReportOptions } from '@/api/reporting'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { categoryPaths } from '@/utils/categories'
import { errorText } from '@/utils/errors'
import { formatMoney, fromMoneyCents } from '@/utils/money'
import AnalyticsPanel from './AnalyticsPanel.vue'
import CashFlow from './CashFlow.vue'
import InflationPanel from './InflationPanel.vue'
import MonthComparison from './MonthComparison.vue'
import NetWorthPanel from './NetWorthPanel.vue'
import PredictionsPanel from './PredictionsPanel.vue'
import PriceAlertsPanel from './PriceAlertsPanel.vue'
import ReportChart from './ReportChart.vue'
import ReportMonth from './ReportMonth.vue'
import { bounds, currentMonth, reportCents } from './reporting-values'

const props = defineProps<{ dashboard?: boolean }>()
const { t, locale, n } = useI18n()
const route = useRoute()
const latest = currentMonth()
const routeMonth = route.query.month
const validMonth = typeof routeMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(routeMonth) && routeMonth >= '0001-02' && routeMonth <= latest
const month = ref(validMonth ? routeMonth : latest)
const breakdown = ref<Breakdown>('category')
const analysis = ref('cashFlow')
type ReportMode =
  | 'spending'
  | ComparisonGrouping
  | 'netWorth'
  | 'inflation'
  | 'priceAlerts'
  | 'predictions'
  | 'analytics'
const initialMode = route.query.comparison
const mode = ref<ReportMode>(
  initialMode === 'incomeSource' ||
    initialMode === 'receiptCategory' ||
    initialMode === 'netWorth' ||
    initialMode === 'inflation' ||
    initialMode === 'priceAlerts' ||
    initialMode === 'predictions' ||
    initialMode === 'analytics'
    ? initialMode
    : 'spending',
)
const drill = ref<{ id: string; label: string } | null>(null)
const drillHeading = ref<HTMLElement>()
const comparisonSection = ref<HTMLElement>()
const showingNetWorth = computed(() => !props.dashboard && mode.value === 'netWorth')
const showingInflation = computed(() => !props.dashboard && mode.value === 'inflation')
const showingPriceAlerts = computed(() => !props.dashboard && mode.value === 'priceAlerts')
const showingPredictions = computed(() => !props.dashboard && mode.value === 'predictions')
const showingAnalytics = computed(() => !props.dashboard && mode.value === 'analytics')
const showingStandalonePanel = computed(
  () =>
    showingNetWorth.value ||
    showingInflation.value ||
    showingPriceAlerts.value ||
    showingPredictions.value ||
    showingAnalytics.value,
)
const grouping = computed<ComparisonGrouping | null>(() =>
  props.dashboard ? 'incomeSource' : mode.value === 'incomeSource' || mode.value === 'receiptCategory' ? mode.value : null,
)
const showingBreakdowns = computed(() => !props.dashboard && mode.value === 'spending')

function queryField(field: string): string | null {
  const value = route.query[field]
  if (typeof value !== 'string') return null
  if (field === 'personId' && value === 'household') return value
  if (field === 'balanceImpact') return ['CHANGED', 'RECORD_ONLY'].includes(value) ? value : null
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ? value : null
}

const filters = reactive({
  ...bounds(month.value),
  accountId: queryField('accountId'),
  personId: queryField('personId'),
  categoryId: queryField('categoryId'),
  merchantId: queryField('merchantId'),
  eventId: queryField('eventId'),
  tagId: queryField('tagId'),
  balanceImpact: queryField('balanceImpact'),
})
const applied = ref({ ...filters })
const data = ref<ReportData | null>(null)
const comparison = ref<ComparisonData | null>(null)
const options = ref<ReportOptions | null>(null)
const filterOpen = ref(false)
const loading = ref(false)
const comparing = ref(false)
const exporting = ref(false)
const error = ref('')
const compareError = ref('')
const optionsError = ref('')
const exportError = ref('')
const retry = ref(0)

const invalidRange = computed(() => Boolean(filters.from) !== Boolean(filters.to) || filters.from > filters.to)
const activeFilters = computed(() => {
  const keys = props.dashboard
    ? ['accountId', 'personId', 'balanceImpact'] as const
    : ['accountId', 'personId', 'categoryId', 'merchantId', 'eventId', 'tagId', 'balanceImpact'] as const
  const entries = keys.flatMap((key): [string, string][] => applied.value[key] ? [[key, applied.value[key]]] : [])
  return Object.fromEntries(entries)
})

const reportQuery = computed(() => new URLSearchParams({
  ...activeFilters.value,
  ...(props.dashboard ? bounds(month.value) : { from: applied.value.from, to: applied.value.to }),
}).toString())
const comparisonQuery = computed(() => grouping.value ? new URLSearchParams({
  ...activeFilters.value, month: month.value, grouping: grouping.value,
  ...(drill.value ? { groupId: drill.value.id } : {}),
}).toString() : '')
const openIncome = computed(() => ({ name: 'reports', query: {
  ...activeFilters.value, month: month.value, comparison: 'incomeSource',
} }))

const choices = computed(() => {
  const named = (items: { id: string; name: string }[] = []) =>
    items.map(({ id, name }) => ({ value: id, title: name }))
  const common = [
    { field: 'accountId' as const, items: options.value?.accounts.map((a) => ({ value: a.id, title: `${a.name} (${a.currency})` })) ?? [] },
    { field: 'personId' as const, items: [{ value: 'household', title: t('reporting.unassigned.person') }, ...named(options.value?.persons)] },
  ]
  return props.dashboard ? common : [
    ...common,
    { field: 'categoryId' as const, items: categoryPaths(options.value?.categories ?? [], locale.value) },
    { field: 'merchantId' as const, items: named(options.value?.merchants) },
    { field: 'eventId' as const, items: named(options.value?.events) },
    { field: 'tagId' as const, items: named(options.value?.tags) },
  ]
})
const impactChoices = computed(() => ['CHANGED', 'RECORD_ONLY'].map((value) => ({ value, title: t(`balance.${value}`) })))
const modeChoices = computed(() => [
  { value: 'spending' as const, title: t('reporting.spending') },
  { value: 'incomeSource' as const, title: t('reporting.householdIncome') },
  { value: 'receiptCategory' as const, title: t('reporting.receiptPurchases') },
  { value: 'netWorth' as const, title: t('reporting.netWorth') },
  { value: 'inflation' as const, title: t('reporting.inflation') },
  { value: 'priceAlerts' as const, title: t('reporting.priceAlerts') },
  { value: 'predictions' as const, title: t('reporting.predictions') },
  { value: 'analytics' as const, title: t('reporting.analytics') },
])
const money = (value: string) => formatMoney(value, 'EUR', locale.value)
const net = computed(() => data.value ? reportCents(data.value.totals.incomeEur) - reportCents(data.value.totals.expenseEur) : 0n)
const netText = computed(() => (net.value > 0n ? '+' : '') + money(fromMoneyCents(net.value)))
const breakdownChoices = computed(() => BREAKDOWNS.map((value) => ({ value, title: t(`reporting.tabs.${value}`) })))

async function loadOptions() {
  optionsError.value = ''
  try {
    options.value = await api<ReportOptions>('GET', '/reports/filters')
  } catch (cause) {
    optionsError.value = errorText(cause, t)
  }
}
onMounted(loadOptions)

watch([reportQuery, showingBreakdowns, retry], async ([query, spending], _previous, cleanup) => {
  data.value = null
  error.value = ''
  loading.value = props.dashboard || spending
  if (!loading.value) return
  let active = true
  cleanup(() => { active = false })
  try {
    const endpoint = props.dashboard ? '/dashboard/summary' : '/reports'
    const result = await api<ReportData>('GET', `${endpoint}?${query}`)
    if (active) data.value = result
  } catch (cause) {
    if (active) error.value = errorText(cause, t)
  } finally {
    if (active) loading.value = false
  }
}, { immediate: true })

watch([mode, month, applied], () => { drill.value = null }, { flush: 'sync' })
watch([comparisonQuery, retry], async ([query], _previous, cleanup) => {
  comparison.value = null
  compareError.value = ''
  comparing.value = Boolean(query)
  if (!query) return
  let active = true
  cleanup(() => { active = false })
  try {
    const result = await api<ComparisonData>('GET', `/reports/comparison?${query}`)
    if (active) comparison.value = result
  } catch (cause) {
    if (active) compareError.value = errorText(cause, t)
  } finally {
    if (active) comparing.value = false
  }
}, { immediate: true })

watch(filterOpen, (open) => { if (open) Object.assign(filters, applied.value) })
function applyFilters() {
  if (showingBreakdowns.value && invalidRange.value) return
  if (showingBreakdowns.value && !filters.from) Object.assign(filters, bounds(latest))
  applied.value = { ...filters }
  filterOpen.value = false
}

async function showProducts(id: string, label: string) {
  drill.value = { id, label }
  await nextTick()
  drillHeading.value?.focus()
}

async function showCategories() {
  drill.value = null
  await nextTick()
  comparisonSection.value?.focus()
}

const canExport = computed(() => Boolean(showingBreakdowns.value ? data.value && !loading.value : comparison.value && !comparing.value))
watch([mode, reportQuery, comparisonQuery, breakdown], () => { exportError.value = '' })
async function exportReport() {
  if (!canExport.value || exporting.value) return
  const standard = showingBreakdowns.value
  const params = new URLSearchParams(standard ? reportQuery.value : comparisonQuery.value)
  const selection = standard ? breakdown.value : grouping.value
  if (standard) params.set('breakdown', breakdown.value)
  params.set('locale', locale.value)
  exporting.value = true
  exportError.value = ''
  try {
    const blob = await apiCsv(`/reports/${standard ? '' : 'comparison/'}export?${params}`)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `monet-${selection}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  } catch (cause) {
    exportError.value = errorText(cause, t)
  } finally {
    exporting.value = false
  }
}

const annualYear = ref(new Date().getFullYear())
const exportingAnnual = ref(false)
async function exportAnnualPack() {
  if (exportingAnnual.value) return
  exportingAnnual.value = true
  exportError.value = ''
  try {
    const year = Math.min(2100, Math.max(2000, Number(annualYear.value) || new Date().getFullYear()))
    const blob = await apiCsv(`/reports/annual-export?year=${year}&locale=${locale.value}`)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `monet-annual-pack-${year}.zip`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  } catch (cause) {
    exportError.value = errorText(cause, t)
  } finally {
    exportingAnnual.value = false
  }
}

function printReport() {
  window.print()
}
</script>

<template>
  <section class="monet-workspace reporting-page">
    <header class="monet-toolbar reporting-header">
      <h1>{{ t(dashboard ? 'nav.dashboard' : 'nav.reports') }}</h1>
      <div class="monet-actions no-print">
        <template v-if="!dashboard">
          <input
            v-model.number="annualYear"
            type="number"
            min="2000"
            max="2100"
            class="monet-input"
            style="width: 5.5rem"
            :aria-label="t('annualExport.year')"
          />
          <button type="button" class="monet-button" :disabled="exportingAnnual" @click="exportAnnualPack">
            {{ t('annualExport.download') }}
          </button>
          <button type="button" class="monet-button monet-button--quiet" @click="printReport">
            {{ t('annualExport.print') }}
          </button>
        </template>
        <ReportMonth v-if="dashboard || grouping" v-model="month" :maximum="latest" />
        <UiDialog v-if="!showingStandalonePanel" v-model="filterOpen" :title="t('reporting.filters')" placement="editor">
          <template #trigger>
            <button type="button" class="monet-button">
              <SlidersHorizontal :size="17" aria-hidden="true" />{{ t('reporting.filters') }}
              <span v-if="Object.keys(activeFilters).length" class="filter-count">{{ Object.keys(activeFilters).length }}</span>
            </button>
          </template>
          <form class="monet-form" @submit.prevent="applyFilters">
            <div class="monet-form__grid">
              <template v-if="showingBreakdowns">
                <UiInput v-model="filters.from" :label="t('reporting.from')" type="date" :max="filters.to || undefined" />
                <UiInput v-model="filters.to" :label="t('reporting.to')" type="date" :min="filters.from || undefined" />
              </template>
              <UiPicker v-for="{ field, items } in choices" :key="field" v-model="filters[field]"
                :label="t(`reporting.${field}`)" :items="items" :disabled="!options && !filters[field]" clearable />
              <UiSelect v-model="filters.balanceImpact" :items="impactChoices" :empty="t('transactions.filterAll')" :label="t('balance.impact')" />
            </div>
            <p v-if="showingBreakdowns && invalidRange" class="monet-notice monet-notice--error" role="alert">{{ t('reporting.invalidRange') }}</p>
            <div v-if="optionsError" class="monet-notice monet-notice--error">
              <p role="alert">{{ optionsError }}</p>
              <button type="button" class="monet-button" @click="loadOptions">{{ t('common.reload') }}</button>
            </div>
            <footer class="monet-form__footer">
              <button type="button" class="monet-button" @click="filterOpen = false">{{ t('common.cancel') }}</button>
              <button type="submit" class="monet-button monet-button--primary" :disabled="showingBreakdowns && invalidRange">{{ t('reporting.apply') }}</button>
            </footer>
          </form>
        </UiDialog>
      </div>
    </header>

    <template v-if="dashboard">
      <div v-if="error" class="monet-notice monet-notice--error">
        <p role="alert">{{ error }}</p>
        <button type="button" class="monet-button" @click="retry++">{{ t('common.reload') }}</button>
      </div>
      <p v-if="loading" class="monet-muted" role="status">{{ t('common.loading') }}</p>
      <template v-if="data">
        <dl class="overview">
          <div><dt>{{ t('reporting.income') }}</dt><dd>{{ money(data.totals.incomeEur) }}</dd></div>
          <div><dt>{{ t('reporting.expense') }}</dt><dd>{{ money(data.totals.expenseEur) }}</dd></div>
          <div><dt>{{ t('reporting.net') }}</dt><dd :class="{ deficit: net < 0n }">{{ netText }}</dd></div>
        </dl>
        <TabsRoot v-model="analysis">
          <TabsList class="analysis-switch" :aria-label="t('reporting.breakdowns')">
            <TabsTrigger v-for="tab in ['cashFlow', 'householdIncome']" :key="tab" :value="tab"
              class="monet-button monet-button--quiet">{{ t(`reporting.${tab}`) }}</TabsTrigger>
          </TabsList>
          <div class="analysis">
            <TabsContent value="cashFlow" class="analysis-panel" force-mount tabindex="-1">
              <h2>{{ t('reporting.cashFlow') }}</h2>
              <CashFlow :data="data" />
            </TabsContent>
            <TabsContent value="householdIncome" class="analysis-panel" force-mount tabindex="-1">
              <h2>{{ t('reporting.householdIncome') }}</h2>
              <p v-if="comparing" class="monet-muted" role="status">{{ t('common.loading') }}</p>
              <div v-if="compareError" class="monet-notice monet-notice--error">
                <p role="alert">{{ compareError }}</p>
                <button type="button" class="monet-button" @click="retry++">{{ t('common.reload') }}</button>
              </div>
              <MonthComparison v-if="comparison" :data="comparison" />
              <RouterLink :to="openIncome" class="report-link">{{ t('reporting.openComparison') }}</RouterLink>
            </TabsContent>
          </div>
        </TabsRoot>
        <dl v-if="data.summary" class="dashboard-facts">
          <div>
            <dt>{{ t('reporting.netWorth') }}</dt>
            <dd>
              <RouterLink :to="{ name: 'reports', query: { comparison: 'netWorth' } }" class="report-link">
                {{ data.summary.balanceEur === null ? t('common.none') : money(data.summary.balanceEur) }}
              </RouterLink>
            </dd>
            <dd
              v-if="data.summary.assetsEur != null && data.summary.liabilitiesEur != null"
              class="monet-muted"
            >
              {{
                t('reporting.netWorthView.dashboardSummary', {
                  assets: money(data.summary.assetsEur),
                  liabilities: money(data.summary.liabilitiesEur),
                })
              }}
            </dd>
            <dd v-if="data.summary.missingBalanceCurrencies.length" class="monet-muted">
              {{ t('reporting.missingRates', { currencies: data.summary.missingBalanceCurrencies.join(', ') }) }}
            </dd>
          </div>
          <div><dt>{{ t('reporting.importedReceipts') }}</dt><dd>{{ n(data.summary.importedReceipts) }}</dd></div>
          <div><dt>{{ t('reporting.inbox') }}</dt><dd><RouterLink :to="{ name: 'inbox' }" class="report-link">{{ n(data.summary.inboxOpen) }}</RouterLink></dd></div>
        </dl>
      </template>
    </template>

    <template v-else>
      <div class="report-controls">
        <UiSelect v-model="mode" :items="modeChoices" :label="t('reporting.reportType')" />
        <UiSelect v-if="showingBreakdowns" v-model="breakdown" :items="breakdownChoices" :label="t('reporting.breakdowns')" />
        <button
          v-if="!showingStandalonePanel"
          type="button"
          class="monet-button"
          :disabled="!canExport || exporting"
          :aria-busy="exporting"
          @click="exportReport"
        >
          <Download :size="17" aria-hidden="true" />{{ t('reporting.export') }}
        </button>
      </div>
      <NetWorthPanel v-if="showingNetWorth" :persons="options?.persons ?? []" />
      <InflationPanel
        v-else-if="showingInflation"
        :categories="options?.categories ?? []"
        :merchants="options?.merchants ?? []"
      />
      <PriceAlertsPanel
        v-else-if="showingPriceAlerts"
        :categories="options?.categories ?? []"
      />
      <PredictionsPanel
        v-else-if="showingPredictions"
        :accounts="options?.accounts ?? []"
      />
      <AnalyticsPanel
        v-else-if="showingAnalytics"
        :persons="options?.persons ?? []"
      />
      <template v-else>
        <p v-if="exportError" class="monet-notice monet-notice--error" role="alert">{{ exportError }}</p>
        <div v-if="error || compareError" class="monet-notice monet-notice--error">
          <p role="alert">{{ error || compareError }}</p>
          <button type="button" class="monet-button" @click="retry++">{{ t('common.reload') }}</button>
        </div>
        <p v-if="loading || comparing" class="monet-muted" role="status">{{ t('common.loading') }}</p>
        <template v-if="showingBreakdowns && data">
          <p class="monet-muted report-period"><time :datetime="data.period.from">{{ data.period.from }}</time> – <time :datetime="data.period.to">{{ data.period.to }}</time></p>
          <p class="report-total monet-number">{{ t('reporting.totalExpenses', { amount: money(data.totals.expenseEur) }) }}</p>
          <ReportChart :breakdown="breakdown" :data="data.breakdowns" />
        </template>
        <section v-if="grouping" ref="comparisonSection" class="report-comparison" tabindex="-1">
          <div v-if="drill" class="monet-toolbar">
            <h2 ref="drillHeading" tabindex="-1">{{ drill.label }}</h2>
            <button type="button" class="monet-button" @click="showCategories">{{ t('reporting.backToCategories') }}</button>
          </div>
          <MonthComparison v-if="comparison" :data="comparison" :drilldown="grouping === 'receiptCategory' && !drill"
            @drill="showProducts" />
        </section>
      </template>
    </template>
  </section>
</template>

<style scoped>
.reporting-page { display: grid; gap: 1rem; }
.reporting-page :is(h1, h2, dl, dd, p) { margin: 0; }
.reporting-header { margin-block-end: 0; }
.filter-count { padding-inline: .3rem; background: var(--monet-selection); font-size: .8rem; }
.overview, .dashboard-facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.overview { border-block: 1px solid var(--monet-divider); }
.overview > div, .dashboard-facts > div { display: grid; gap: .3rem; align-content: start; padding: .8rem; min-width: 0; }
.overview > div + div, .dashboard-facts > div + div { border-inline-start: 1px solid var(--monet-divider); }
.overview dt, .dashboard-facts dt { color: var(--monet-muted); font-size: .86rem; }
.overview dt { letter-spacing: .055em; text-transform: uppercase; }
.overview dd { font-variant-numeric: tabular-nums; font-size: clamp(1rem, 3.3vw, 2.65rem); font-weight: 700; letter-spacing: -.03em; }
.overview .deficit { color: var(--monet-error); }
.analysis { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.analysis-panel { padding: .65rem 1.15rem .85rem; display: grid; align-content: start; gap: .7rem; min-width: 0; }
.analysis-panel:first-child { padding-inline-start: 0; }
.analysis-panel + .analysis-panel { border-inline-start: 1px solid var(--monet-divider); padding-inline-end: 0; }
.analysis-switch { display: none; }
.report-link { color: var(--monet-accent); text-underline-offset: .2em; justify-self: start; }
.report-link:focus-visible { outline: 2px solid var(--monet-focus); }
.dashboard-facts { border-block-start: 1px solid var(--monet-divider); }
.dashboard-facts dd { font-weight: 600; font-variant-numeric: tabular-nums; }
.dashboard-facts dd.monet-muted { font-weight: 400; font-size: .82rem; }
.report-controls { display: flex; align-items: end; flex-wrap: wrap; gap: .65rem; }
.report-controls > .monet-control { flex: 1 1 12rem; }
.report-total { font-size: 1.2rem; font-weight: 650; }
.report-period { font-size: .9rem; }
.report-comparison { max-width: 50rem; width: 100%; }

@media (max-width: 767px) {
  .analysis { grid-template-columns: minmax(0, 1fr); }
  .analysis-panel, .analysis-panel + .analysis-panel { border: 0; padding: 0; }
  .analysis-panel[data-state='inactive'] { display: none; }
  .analysis-switch { display: flex; border-block-end: 1px solid var(--monet-divider); }
  .analysis-switch button { flex: 1; border: 0; border-block-end: 3px solid transparent; }
  .analysis-switch button[aria-selected='true'] { color: var(--monet-accent); border-color: var(--monet-signal); }
  .analysis-panel h2 { position: absolute; clip-path: inset(50%); }
  .overview > div, .dashboard-facts > div { padding: .55rem .38rem; }
}
</style>
