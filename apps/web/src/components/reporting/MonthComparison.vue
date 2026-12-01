<script setup lang="ts">
import { ArrowRight } from '@lucide/vue'
import type { BarSeriesOption } from 'echarts/charts'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ComparedRow, MonthComparison } from '@/api/reporting'
import { formatMoney } from '@/utils/money'
import { magnitude, ratio, reportCents } from './reporting-values'

const Plot = defineAsyncComponent(() => import('./ReportPlot.vue'))
const props = defineProps<{ data: MonthComparison; drilldown?: boolean }>()
const emit = defineEmits<{ drill: [id: string, label: string] }>()
const { t, locale } = useI18n()
const selectedId = ref<string | null>()
const focusedId = ref<string | null>()
watch(() => props.data, () => {
  selectedId.value = undefined
  focusedId.value = undefined
})

const money = (value: string) => formatMoney(value, 'EUR', locale.value)
const change = (value: string) => (reportCents(value) > 0n ? '+' : '') + money(value)
const signed = computed(() => props.data.rows.some(({ previousEur, currentEur }) =>
  reportCents(previousEur) < 0n || reportCents(currentEur) < 0n,
))
const periodLabel = computed(() => new Intl.DateTimeFormat(locale.value === 'sk' ? 'sk-SK' : 'en-GB', {
  month: 'long', year: 'numeric', timeZone: 'UTC',
}))
const shortPeriodLabel = computed(() => new Intl.DateTimeFormat(locale.value === 'sk' ? 'sk-SK' : 'en-GB', {
  month: 'short', year: 'numeric', timeZone: 'UTC',
}))
const dateLabel = computed(() => new Intl.DateTimeFormat(locale.value === 'sk' ? 'sk-SK' : 'en-GB', {
  month: 'short', day: 'numeric', timeZone: 'UTC',
}))
const monthName = (month: string) => periodLabel.value.format(new Date(`${month}-01T00:00:00Z`))
const shortMonthName = (month: string) => shortPeriodLabel.value.format(new Date(`${month}-01T00:00:00Z`))
function dates({ from, to }: MonthComparison['current']) {
  const start = dateLabel.value.format(new Date(`${from}T00:00:00Z`))
  if (from === to) return start
  return `${start} – ${dateLabel.value.format(new Date(`${to}T00:00:00Z`))}`
}

function name(row: ComparedRow) {
  return (locale.value === 'sk' ? row.nameSk : row.nameEn) ?? t(
    props.data.grouping === 'incomeSource' ? 'reporting.unassignedIncome'
      : props.data.groupId ? 'reporting.unlinkedProducts' : 'reporting.unassigned.category',
  )
}

const selected = computed(() => props.data.rows.find(({ id }) => id === (focusedId.value !== undefined ? focusedId.value : selectedId.value)))
const chosen = computed(() => props.data.rows.find(({ id }) => id === selectedId.value))
function select(id: string | null) {
  focusedId.value = undefined
  selectedId.value = selectedId.value === id ? undefined : id
}

const palette = ['#c7783d', '#688c79', '#748da8', '#a58b57', '#a384a9', '#8a8f96']
const height = computed(() => 140 + props.data.rows.length * 5)
const ribbons = computed(() => {
  if (signed.value) return []
  const a = reportCents(props.data.totals.previousEur)
  const b = reportCents(props.data.totals.currentEur)
  const max = a > b ? a : b
  const extent = 126
  let left = 4 + (extent - ratio(a, max) * extent) / 2
  let right = 4 + (extent - ratio(b, max) * extent) / 2
  return props.data.rows.map((row, i) => {
    const l = ratio(reportCents(row.previousEur), max) * extent
    const r = ratio(reportCents(row.currentEur), max) * extent
    const path = `M 12 ${left} C 170 ${left} 250 ${right} 408 ${right} L 408 ${right + r}
      C 250 ${right + r} 170 ${left + l} 12 ${left + l} Z`
    left += l + 5
    right += r + 5
    return { row, path, color: palette[i % palette.length] }
  })
})
const bars = computed(() => {
  const all = props.data.rows.flatMap((row) => [reportCents(row.previousEur), reportCents(row.currentEur)])
  const maximum = all.reduce((max, value) => magnitude(value) > max ? magnitude(value) : max, 0n)
  const series: BarSeriesOption[] = (['previousEur', 'currentEur'] as const).map((column, index) => ({
    type: 'bar',
    data: props.data.rows.map((row) => ({
      value: ratio(reportCents(row[column]), maximum),
      itemStyle: { color: index ? '#c7783d' : '#748da8', opacity: !selected.value || selected.value.id === row.id ? 1 : 0.35 },
    })),
  }))
  return {
    grid: { top: 8, bottom: 8, left: 3, right: 3 },
    xAxis: { type: 'value' as const, min: -1, max: 1, show: false },
    yAxis: { type: 'category' as const, inverse: true, data: props.data.rows.map(name), axisLabel: { show: false }, axisTick: { show: false }, axisLine: { lineStyle: { color: '#868e95' } } },
    series,
  }
})
</script>

<template>
  <div class="comparison">
    <div class="window-head" :class="{ signed }">
      <div v-for="(period, index) in [data.previous, data.current]" :key="period.month">
        <span>{{ monthName(period.month) }}</span>
        <small class="monet-muted">{{ dates(period) }}</small>
        <strong class="monet-number">{{ money(index ? data.totals.currentEur : data.totals.previousEur) }}</strong>
      </div>
    </div>
    <p v-if="!data.rows.length" class="monet-muted">{{ t('reporting.empty') }}</p>
    <template v-else>
      <Plot v-if="signed" :options="bars" :height="Math.max(90, data.rows.length * 34)"
        @select="index => data.rows[index] && select(data.rows[index].id)" />
      <svg v-else :viewBox="`0 0 420 ${height}`" class="ribbons" aria-hidden="true">
        <path v-for="{ row, path, color } in ribbons" :key="row.id ?? 'unassigned'" :d="path" :fill="color"
          :class="{ dimmed: selected && selected.id !== row.id, active: selected?.id === row.id }"
          @pointerenter="focusedId = row.id" @pointerleave="focusedId = undefined" @click="select(row.id)" />
      </svg>
      <p class="chart-readout monet-number" role="status">
        <template v-if="selected">
          <strong>{{ name(selected) }}</strong>
          <span>{{ money(selected.previousEur) }} → {{ money(selected.currentEur) }}</span>
          <strong>{{ change(selected.changeEur) }}</strong>
        </template>
        <template v-else>
          <span>{{ t('reporting.change') }}</span>
          <strong>{{ change(data.totals.changeEur) }}</strong>
        </template>
      </p>
      <table class="comparison-table monet-number">
        <caption class="monet-visually-hidden">{{ t(data.grouping === 'incomeSource' ? 'reporting.householdIncome' : 'reporting.receiptPurchases') }}</caption>
        <thead>
          <tr>
            <th scope="col">{{ t(data.grouping === 'incomeSource' ? 'incomeSources.source' : data.groupId ? 'reporting.product' : 'reporting.categoryId') }}</th>
            <th scope="col">{{ shortMonthName(data.previous.month) }}</th>
            <th scope="col">{{ shortMonthName(data.current.month) }}</th>
            <th scope="col">{{ t('reporting.change') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in data.rows" :key="row.id ?? 'unassigned'" :class="{ 'selected-row': selected?.id === row.id }">
            <th scope="row">
              <button type="button" class="row-select"
                :aria-pressed="selectedId === row.id" @click="select(row.id)" @focus="focusedId = row.id" @blur="focusedId = undefined">
                {{ name(row) }}<small v-if="row.archived">{{ t('accounts.archived') }}</small>
              </button>
            </th>
            <td>{{ money(row.previousEur) }}</td>
            <td>{{ money(row.currentEur) }}</td>
            <td>{{ change(row.changeEur) }}</td>
          </tr>
        </tbody>
      </table>
      <button v-if="drilldown && selectedId !== undefined" type="button" class="monet-button drill-button"
        @click="emit('drill', selectedId ?? 'uncategorized', chosen ? name(chosen) : '')">
        {{ t('reporting.showProducts') }}<ArrowRight :size="16" aria-hidden="true" />
      </button>
    </template>
  </div>
</template>

<style scoped>
.comparison { display: grid; gap: .65rem; min-width: 0; }
.comparison p { margin: 0; }
.window-head { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem; padding: .65rem .5rem; }
.window-head > div { display: grid; }
.window-head > div:last-child { text-align: end; }
.window-head strong { font-size: 1.15rem; }
.window-head.signed strong::before { display: inline-block; width: .65rem; height: .65rem; margin-inline-end: .4rem; background: #748da8; content: ''; }
.window-head.signed > div:last-child strong::before { background: #c7783d; }
.ribbons { width: 100%; display: block; height: clamp(8rem, 22vw, 14rem); }
.ribbons path { cursor: pointer; opacity: .8; }
.ribbons path.dimmed { opacity: .2; }
.ribbons path.active { opacity: 1; stroke: var(--monet-accent); stroke-width: 1; }
.chart-readout { display: flex; flex-wrap: wrap; gap: .25rem .65rem; min-height: 2.75rem; align-items: baseline; padding: .55rem .65rem; border-inline-start: 3px solid var(--monet-signal); background: var(--monet-surface); }
.comparison-table { border-collapse: collapse; table-layout: fixed; width: 100%; font-size: .875rem; }
.comparison-table :is(th, td) { padding: .4rem .25rem; border-block-end: 1px solid var(--monet-divider); text-align: end; overflow-wrap: anywhere; }
.comparison-table th:first-child { width: 32%; text-align: start; padding-inline-start: .3rem; }
.comparison-table td { vertical-align: middle; }
.comparison-table thead { color: var(--monet-muted); }
.comparison-table .selected-row { background: var(--monet-selection); }
.row-select { display: block; min-height: var(--monet-touch); padding: .3rem; text-align: start; width: 100%; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.row-select:focus-visible { outline: 2px solid var(--monet-focus); }
.row-select small { display: block; color: var(--monet-muted); }
.drill-button { justify-self: start; }
@media (max-width: 430px) {
  .comparison-table { font-size: .75rem; }
}
</style>
