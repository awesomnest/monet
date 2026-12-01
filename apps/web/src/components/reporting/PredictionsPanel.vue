<script setup lang="ts">
import type { BarSeriesOption } from 'echarts/charts'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { BudgetPaceItem, PredictionsReport, RecurringExpenseItem } from '@/api/reporting'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'
import { magnitude, ratio, reportCents } from './reporting-values'

const Plot = defineAsyncComponent(() => import('./ReportPlot.vue'))

const props = defineProps<{ accounts: { id: string; name: string; currency: string }[] }>()
const { t, locale } = useI18n()

type HorizonChoice = '3' | '6'
const months = ref<HorizonChoice>('3')
const accountId = ref<string | null>(null)
const data = ref<PredictionsReport | null>(null)
const loading = ref(false)
const error = ref('')
const retry = ref(0)

const horizonChoices = computed<{ value: HorizonChoice; title: string }[]>(() => [
  { value: '3', title: t('reporting.predictionsView.horizonMonths', { count: 3 }) },
  { value: '6', title: t('reporting.predictionsView.horizonMonths', { count: 6 }) },
])

const accountChoices = computed(() =>
  props.accounts.map((a) => ({ value: a.id, title: `${a.name} (${a.currency})` })),
)

const moneyEur = (value: string) => formatMoney(value, 'EUR', locale.value)
const signedEur = (value: string) => {
  const cents = reportCents(value)
  return (cents > 0n ? '+' : '') + moneyEur(value)
}

const monthFormatter = computed(
  () =>
    new Intl.DateTimeFormat(locale.value === 'sk' ? 'sk-SK' : 'en-GB', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }),
)
const formatMonth = (ym: string) => monthFormatter.value.format(new Date(`${ym}-01T00:00:00Z`))

const queryString = computed(() => {
  const params = new URLSearchParams({ months: months.value })
  if (accountId.value) params.set('accountId', accountId.value)
  return params.toString()
})

watch(
  [queryString, retry],
  async ([query], _prev, cleanup) => {
    data.value = null
    error.value = ''
    loading.value = true
    let active = true
    cleanup(() => {
      active = false
    })
    try {
      const result = await api<PredictionsReport>('GET', `/reports/predictions?${query}`)
      if (active) data.value = result
    } catch (cause) {
      if (active) error.value = errorText(cause, t)
    } finally {
      if (active) loading.value = false
    }
  },
  { immediate: true },
)

function categoryName(item: BudgetPaceItem | RecurringExpenseItem): string | null {
  if ('nameEn' in item) return locale.value === 'sk' ? item.nameSk : item.nameEn
  return locale.value === 'sk' ? item.categoryNameSk : item.categoryNameEn
}

const forecastChartOptions = computed(() => {
  const rows = data.value?.forecast ?? []
  let maxAbs = 0n
  for (const row of rows) {
    for (const raw of [row.expectedIncomeEur, row.expectedExpenseEur]) {
      const c = magnitude(reportCents(raw))
      if (c > maxAbs) maxAbs = c
    }
  }
  const scale = maxAbs === 0n ? 100n : maxAbs

  const incomeSeries: BarSeriesOption = {
    name: 'income',
    type: 'bar',
    itemStyle: { color: '#2e7d5b' },
    data: rows.map((r) => ratio(reportCents(r.expectedIncomeEur), scale)),
  }
  const expenseSeries: BarSeriesOption = {
    name: 'expense',
    type: 'bar',
    itemStyle: { color: '#ff750c' },
    data: rows.map((r) => ratio(reportCents(r.expectedExpenseEur), scale)),
  }

  return {
    grid: { top: 14, right: 14, bottom: 26, left: 14 },
    xAxis: {
      type: 'category' as const,
      data: rows.map((r) => formatMonth(r.month)),
      axisLine: { lineStyle: { color: '#868e95' } },
      axisTick: { show: false },
      axisLabel: { color: '#6c757d', fontSize: 11 },
    },
    yAxis: { type: 'value' as const, min: 0, max: 1.05, show: false },
    series: [incomeSeries, expenseSeries],
  }
})
</script>

<template>
  <section class="predictions-panel">
    <div class="pred-controls">
      <UiSelect v-model="months" :items="horizonChoices" :label="t('reporting.predictionsView.horizon')" />
      <UiPicker
        v-if="accountChoices.length"
        v-model="accountId"
        :items="accountChoices"
        :label="t('reporting.accountId')"
        clearable
      />
    </div>

    <div v-if="error" class="monet-notice monet-notice--error">
      <p role="alert">{{ error }}</p>
      <button type="button" class="monet-button" @click="retry++">{{ t('common.reload') }}</button>
    </div>
    <p v-if="loading" class="monet-muted" role="status">{{ t('common.loading') }}</p>

    <template v-if="data">
      <p v-if="data.methodology.limitedHistory" class="monet-notice" role="status">
        {{ t('reporting.predictionsView.limitedHistory', { months: data.methodology.trailingMonthsUsed }) }}
      </p>

      <dl class="pred-kpis">
        <div>
          <dt>{{ t('reporting.predictionsView.actualMtd') }}</dt>
          <dd class="monet-number">{{ moneyEur(data.currentMonth.actualMtdExpenseEur) }}</dd>
          <dd class="monet-muted pred-sub">
            {{ t('reporting.predictionsView.daysProgress', { elapsed: data.currentMonth.elapsedDays, total: data.currentMonth.daysInMonth }) }}
          </dd>
        </div>
        <div>
          <dt>{{ t('reporting.predictionsView.upcomingRecurring') }}</dt>
          <dd class="monet-number">{{ moneyEur(data.currentMonth.upcomingRecurringEur) }}</dd>
          <dd class="monet-muted pred-sub">
            {{ t('reporting.predictionsView.variableRemaining', { amount: moneyEur(data.currentMonth.projectedVariableRemainingEur) }) }}
          </dd>
        </div>
        <div>
          <dt>{{ t('reporting.predictionsView.projectedEnd') }}</dt>
          <dd class="monet-number">{{ moneyEur(data.currentMonth.projectedExpenseEur) }}</dd>
          <dd class="monet-muted pred-sub">{{ formatMonth(data.currentMonth.month) }}</dd>
        </div>
        <div>
          <dt>{{ t('reporting.predictionsView.projectedNet') }}</dt>
          <dd
            class="monet-number"
            :class="{
              positive: reportCents(data.currentMonth.projectedNetEur) > 0n,
              deficit: reportCents(data.currentMonth.projectedNetEur) < 0n,
            }"
          >
            {{ signedEur(data.currentMonth.projectedNetEur) }}
          </dd>
          <dd class="monet-muted pred-sub">
            {{ t('reporting.predictionsView.expectedIncome', { amount: moneyEur(data.currentMonth.projectedIncomeEur) }) }}
          </dd>
        </div>
      </dl>

      <div class="pred-columns">
        <section class="pred-section">
          <h2>{{ t('reporting.predictionsView.budgetWatch') }}</h2>
          <p v-if="!data.budgetWatch.length" class="monet-muted">{{ t('reporting.predictionsView.noBudgets') }}</p>
          <ul v-else class="pred-list" role="list">
            <li v-for="item in data.budgetWatch" :key="item.categoryId" class="pred-row">
              <div class="pred-row__main">
                <span class="pred-row__title">
                  <strong>{{ categoryName(item) }}</strong>
                  <span class="pred-badge" :class="`pred-status--${item.status.toLowerCase()}`">
                    {{ t(`reporting.predictionsView.budgetStatus.${item.status}`) }}
                  </span>
                </span>
                <span class="monet-muted pred-row__meta">
                  {{ t('reporting.predictionsView.budgetLine', { actual: moneyEur(item.actualMtdEur), projected: moneyEur(item.projectedMonthEndEur), limit: moneyEur(item.limitEur) }) }}
                </span>
              </div>
              <strong class="monet-number" :class="{ deficit: item.status === 'OVER_BUDGET' }">
                {{ item.projectedUtilizationPct }}%
              </strong>
            </li>
          </ul>
        </section>

        <section class="pred-section">
          <h2>{{ t('reporting.predictionsView.recurringHeading') }}</h2>
          <p v-if="!data.recurring.length" class="monet-muted">{{ t('reporting.predictionsView.noRecurring') }}</p>
          <ul v-else class="pred-list" role="list">
            <li v-for="item in data.recurring" :key="item.key" class="pred-row" :class="{ paid: item.paidThisMonth }">
              <div class="pred-row__main">
                <span class="pred-row__title">
                  <strong>{{ item.label }}</strong>
                  <span class="pred-badge">{{ t(`reporting.predictionsView.sources.${item.source}`) }}</span>
                  <span v-if="item.paidThisMonth" class="monet-muted">({{ t('reporting.predictionsView.paid') }})</span>
                </span>
                <span class="monet-muted pred-row__meta">
                  <template v-if="categoryName(item)">{{ categoryName(item) }} · </template>
                  <template v-if="item.expectedDay">{{ t('reporting.predictionsView.aroundDay', { day: item.expectedDay }) }}</template>
                  <template v-else>{{ t('reporting.predictionsView.monthlyObligation') }}</template>
                </span>
              </div>
              <strong class="monet-number">{{ moneyEur(item.expectedAmountEur) }}</strong>
            </li>
          </ul>
        </section>
      </div>

      <section v-if="data.forecast.length" class="pred-section">
        <div class="pred-section__head">
          <h2>{{ t('reporting.predictionsView.forecastHeading') }}</h2>
          <div class="pred-legend">
            <span><i class="pred-dot pred-dot--income" aria-hidden="true" />{{ t('reporting.income') }}</span>
            <span><i class="pred-dot pred-dot--expense" aria-hidden="true" />{{ t('reporting.expense') }}</span>
          </div>
        </div>
        <Plot :options="forecastChartOptions" :height="200" />
        <ul class="pred-list" role="list">
          <li v-for="row in data.forecast" :key="row.month" class="pred-row">
            <div class="pred-row__main">
              <strong>{{ formatMonth(row.month) }}</strong>
              <span class="monet-muted pred-row__meta">
                {{
                  t('reporting.predictionsView.forecastDetail', {
                    income: moneyEur(row.expectedIncomeEur),
                    expense: moneyEur(row.expectedExpenseEur),
                    low: moneyEur(row.lowExpenseEur),
                    high: moneyEur(row.highExpenseEur),
                  })
                }}
              </span>
            </div>
            <strong
              class="monet-number"
              :class="{
                positive: reportCents(row.expectedNetEur) > 0n,
                deficit: reportCents(row.expectedNetEur) < 0n,
              }"
            >
              {{ signedEur(row.expectedNetEur) }}
            </strong>
          </li>
        </ul>
      </section>
    </template>
  </section>
</template>

<style scoped>
.predictions-panel { display: grid; gap: 1.15rem; min-width: 0; }
.predictions-panel :is(h2, p, dl, dd, ul) { margin: 0; }
.pred-controls { display: flex; flex-wrap: wrap; align-items: end; gap: .65rem; }
.pred-controls > :deep(.monet-control) { flex: 0 1 14rem; min-width: 11rem; }

.pred-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-block: 1px solid var(--monet-divider); }
.pred-kpis > div { display: grid; gap: .25rem; align-content: start; padding: .8rem; min-width: 0; }
.pred-kpis > div + div { border-inline-start: 1px solid var(--monet-divider); }
.pred-kpis dt { color: var(--monet-muted); font-size: .82rem; letter-spacing: .05em; text-transform: uppercase; }
.pred-kpis dd:first-of-type { font-size: clamp(1rem, 2.2vw, 1.75rem); font-weight: 700; letter-spacing: -.02em; }
.pred-sub { font-size: .8rem; }
.positive { color: var(--monet-success); }
.deficit { color: var(--monet-error); }

.pred-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
.pred-section { display: grid; gap: .7rem; min-width: 0; align-content: start; }
.pred-section__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; }
.pred-legend { display: flex; gap: 1rem; font-size: .85rem; }
.pred-legend > span { display: inline-flex; align-items: center; gap: .4rem; }
.pred-dot { inline-size: .65rem; block-size: .65rem; border-radius: 2px; display: inline-block; }
.pred-dot--income { background: #2e7d5b; }
.pred-dot--expense { background: #ff750c; }

.pred-list { list-style: none; padding: 0; border: 1px solid var(--monet-divider); background: var(--monet-surface); }
.pred-row { display: flex; justify-content: space-between; align-items: center; gap: .75rem; padding: .55rem .85rem; }
.pred-row + .pred-row { border-block-start: 1px solid var(--monet-divider); }
.pred-row.paid { opacity: .68; }
.pred-row__main { display: grid; gap: .18rem; min-width: 0; }
.pred-row__title { display: flex; flex-wrap: wrap; align-items: center; gap: .45rem; }
.pred-row__meta { font-size: .82rem; }
.pred-badge { font-size: .74rem; padding: .1rem .4rem; border: 1px solid var(--monet-divider); background: var(--monet-selection); }
.pred-status--over_budget { border-color: var(--monet-error); color: var(--monet-error); }
.pred-status--at_risk { border-color: var(--monet-signal); color: var(--monet-accent); }
.pred-status--on_track { border-color: var(--monet-success); color: var(--monet-success); }

@media (max-width: 900px) {
  .pred-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pred-kpis > div:nth-child(3) { border-inline-start: 0; border-block-start: 1px solid var(--monet-divider); }
  .pred-kpis > div:nth-child(4) { border-block-start: 1px solid var(--monet-divider); }
  .pred-columns { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .pred-kpis { grid-template-columns: minmax(0, 1fr); }
  .pred-kpis > div + div { border-inline-start: 0; border-block-start: 1px solid var(--monet-divider); }
}
</style>
