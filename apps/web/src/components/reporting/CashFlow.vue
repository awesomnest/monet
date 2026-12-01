<script setup lang="ts">
import type { BarSeriesOption, SankeySeriesOption } from 'echarts/charts'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReportData } from '@/api/reporting'
import { formatMoney, fromMoneyCents } from '@/utils/money'
import { magnitude, ratio, reportCents } from './reporting-values'

const Plot = defineAsyncComponent(() => import('./ReportPlot.vue'))
const props = defineProps<{ data: ReportData }>()
const { t, locale } = useI18n()
const money = (cents: bigint) => formatMoney(fromMoneyCents(cents), 'EUR', locale.value)
const income = computed(() => reportCents(props.data.totals.incomeEur))
const expenses = computed(() => reportCents(props.data.totals.expenseEur))
const selectedId = ref<string>()
watch(() => props.data, () => { selectedId.value = undefined })

const categories = computed(() => props.data.breakdowns.category.map((row) => ({
  id: row.id ?? 'uncategorized',
  label: (locale.value === 'sk' ? row.nameSk : row.nameEn) ?? t('reporting.unassigned.category'),
  cents: reportCents(row.expenseEur),
  color: '#858e96',
})))
const signed = computed(() => categories.value.some(({ cents }) => cents < 0n))
const shortfall = computed(() => expenses.value > income.value ? expenses.value - income.value : 0n)
const destinations = computed(() => {
  if (signed.value) return categories.value
  const rows = categories.value.filter(({ cents }) => cents > 0n)
  if (rows.length > 5) {
    const other = rows.splice(4).reduce((sum, row) => sum + row.cents, 0n)
    rows.push({ id: 'other', label: t('reporting.otherExpenses'), cents: other, color: '#858e96' })
  }
  if (income.value > expenses.value) {
    rows.push({ id: 'surplus', label: t('reporting.surplus'), cents: income.value - expenses.value, color: '#ff750c' })
  }
  return rows
})
const selected = computed(() => destinations.value.find(({ id }) => id === selectedId.value))
const share = computed(() => {
  if (income.value === 0n) return t('reporting.shareUnavailable')
  const cents = selected.value?.cents ?? expenses.value
  const thousandths = (magnitude(cents) * 1000n + income.value / 2n) / income.value
  const digits = thousandths.toString().padStart(4, '0')
  const proportion = `${cents < 0n ? '-' : ''}${digits.slice(0, -3)}.${digits.slice(-3)}`
  return new Intl.NumberFormat(locale.value === 'sk' ? 'sk-SK' : 'en-GB', {
    style: 'percent', maximumFractionDigits: 1,
  }).format(proportion as unknown as number)
})
const active = (id: string) => !selected.value || selected.value.id === id
const colorFor = (row: { id: string; color: string }) => selected.value?.id === row.id ? '#ff750c' : row.color
function select(id: string) {
  if (destinations.value.some((row) => row.id === id)) selectedId.value = selectedId.value === id ? undefined : id
}
const options = computed(() => {
  if (signed.value) {
    const maximum = destinations.value.reduce((max, row) => magnitude(row.cents) > max ? magnitude(row.cents) : max, 0n)
    const series: BarSeriesOption = {
      type: 'bar', data: destinations.value.map((row) => ({
          name: row.id, value: ratio(row.cents, maximum), itemStyle: { color: colorFor(row), opacity: active(row.id) ? 1 : 0.35 },
      })),
    }
    return {
      grid: { top: 4, bottom: 4, left: 3, right: 3 },
      xAxis: { type: 'value' as const, min: -1, max: 1, show: false },
      yAxis: { type: 'category' as const, inverse: true, data: destinations.value.map(({ label }) => label),
        axisLabel: { show: false }, axisTick: { show: false }, axisLine: { lineStyle: { color: '#868e95' } } },
      series: [series],
    }
  }
  const total = income.value + shortfall.value
  const links: NonNullable<SankeySeriesOption['links']> = []
  for (const row of destinations.value) {
    const addLink = (source: string, funding: bigint) => {
      if (funding > 0n) links.push({
        source, target: row.id, value: Math.max(0.000001, ratio(row.cents * funding, total * total)),
        lineStyle: { color: colorFor(row), opacity: active(row.id) ? 0.68 : 0.2 },
      })
    }
    addLink('income', income.value)
    addLink('shortfall', shortfall.value)
  }
  const series: SankeySeriesOption = {
    type: 'sankey', left: 4, right: 4, top: 5, bottom: 5, nodeWidth: 16, nodeGap: 10,
    draggable: false, layoutIterations: 0, label: { show: false },
    data: [
      ...(income.value > 0n ? [{ name: 'income', depth: 0, itemStyle: { color: '#ff750c' } }] : []),
      ...(shortfall.value > 0n ? [{ name: 'shortfall', depth: 0, itemStyle: { color: '#b6635c' } }] : []),
      ...destinations.value.map((row) => ({
        name: row.id, depth: 1, itemStyle: { color: colorFor(row), opacity: active(row.id) ? 1 : 0.35 },
      })),
    ],
    links,
  }
  return { series: [series] }
})
</script>

<template>
  <div class="cash-flow">
    <div class="flow-head">
      <div class="flow-origin"><span>{{ t('reporting.income') }}</span><strong>{{ money(income) }}</strong></div>
      <div><span>{{ t('reporting.expense') }}</span><strong>{{ money(expenses) }}</strong></div>
    </div>
    <p v-if="!destinations.length" class="monet-muted">{{ t('reporting.empty') }}</p>
    <template v-else>
      <Plot :options="options" :height="signed ? Math.max(100, destinations.length * 30) : 180" @select="(index, name) => select(name || destinations[index]?.id || '')" />
      <p v-if="shortfall > 0n" class="shortfall">
        {{ t('reporting.shortfall') }} <strong class="monet-number">{{ money(shortfall) }}</strong>
      </p>
      <p class="flow-selection" role="status">
        <template v-if="selected">
          <strong>{{ selected.label }}</strong>
          <span class="monet-number">{{ money(selected.cents) }}</span>
        </template>
        <span>{{ t('reporting.shareOfIncome', { value: share }) }}</span>
      </p>
      <ul class="destinations" role="list">
        <li v-for="row in destinations" :key="row.id">
          <button type="button" class="destination" :aria-pressed="selectedId === row.id" @click="select(row.id)">
            <span><i :style="{ background: colorFor(row) }" aria-hidden="true" />{{ row.label }}</span>
            <strong class="monet-number">{{ money(row.cents) }}</strong>
          </button>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.cash-flow { display: grid; gap: .65rem; min-width: 0; }
.cash-flow :is(p, ul) { margin: 0; }
.flow-head { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem; padding: .65rem .5rem; }
.flow-head > div { display: grid; }
.flow-origin { justify-self: start; padding: .3rem .65rem; background: var(--monet-signal); color: var(--monet-on-signal); }
.flow-head > div:last-child { text-align: end; }
.flow-head strong { font-size: 1.15rem; font-variant-numeric: tabular-nums; }
.shortfall { color: var(--monet-error); padding-inline: .5rem; }
.flow-selection { display: flex; flex-wrap: wrap; gap: .25rem .65rem; padding: .55rem .65rem; border-inline-start: 3px solid var(--monet-signal); background: var(--monet-surface); }
.destinations { padding: 0; list-style: none; }
.destination { display: flex; justify-content: space-between; align-items: center; min-height: var(--monet-touch); width: 100%; gap: .5rem; padding: .35rem .5rem; border: 0; border-block-end: 1px solid var(--monet-divider); background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
.destination[aria-pressed='true'], .destination:hover { background: var(--monet-selection); }
.destination:focus-visible { outline: 2px solid var(--monet-focus); outline-offset: -2px; }
.destination > span { display: flex; align-items: center; gap: .5rem; }
.destination i { width: .65rem; height: .65rem; flex: none; }
</style>
