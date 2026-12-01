<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Breakdown, ReportData } from '@/api/reporting'
import { formatMoney } from '@/utils/money'
import { magnitude, ratio, reportCents } from './reporting-values'

const props = defineProps<{
  breakdown: Breakdown
  data: ReportData['breakdowns']
}>()
const { locale, t } = useI18n()

const hasIncome = computed(() => props.breakdown === 'monthly' || props.breakdown === 'balanceImpact')
const monthFormatter = computed(
  () =>
    new Intl.DateTimeFormat(locale.value === 'sk' ? 'sk-SK' : 'en-GB', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }),
)

const rows = computed(() => {
  if (props.breakdown === 'monthly') {
    return props.data.monthly.map((row) => ({
      key: row.month,
      label: monthFormatter.value.format(new Date(`${row.month}-01T00:00:00Z`)),
      series: [
        { name: 'income', value: row.incomeEur },
        { name: 'expense', value: row.expenseEur },
      ],
    }))
  }
  if (props.breakdown === 'balanceImpact') {
    return (props.data.balanceImpact ?? []).map((row) => ({
      key: row.id ?? 'unassigned', label: t(`balance.${row.id}`),
      series: [{ name: 'income', value: row.incomeEur ?? '0.00' }, { name: 'expense', value: row.expenseEur }],
    }))
  }
  return props.data[props.breakdown].map((row) => ({
    key: row.id ?? 'unassigned',
    label:
      (locale.value === 'sk' ? row.nameSk : row.nameEn) ??
      t(`reporting.unassigned.${props.breakdown}`),
    series: [{ name: 'expense', value: row.expenseEur }],
  }))
})

const scale = computed(() => {
  let max = 0n
  let signed = false
  for (const row of rows.value) {
    for (const { value } of row.series) {
      const amount = reportCents(value)
      if (amount < 0n) signed = true
      if (magnitude(amount) > max) max = magnitude(amount)
    }
  }
  return { max, signed }
})

function barStyle(value: string) {
  const amount = reportCents(value)
  const { max, signed } = scale.value
  // Convert the exact ratio to a CSS percentage. Currency display still uses the original string.
  const width = ratio(magnitude(amount), max) * (signed ? 50 : 100)
  const start = amount < 0n ? 50 - width : signed ? 50 : 0
  return { width: `${width}%`, insetInlineStart: `${start}%` }
}
</script>

<template>
  <section class="report-chart">
    <h2>{{ t(`reporting.charts.${breakdown}`) }}</h2>
    <p v-if="!rows.length" class="monet-muted">{{ t('reporting.empty') }}</p>
    <template v-else>
      <div v-if="hasIncome" class="chart-legend">
        <span><i class="chart-key income" aria-hidden="true" />{{ t('reporting.income') }}</span>
        <span><i class="chart-key expense" aria-hidden="true" />{{ t('reporting.expense') }}</span>
      </div>
      <ul class="chart-rows" role="list">
        <li v-for="row in rows" :key="row.key" class="chart-row">
          <div class="row-heading">
            <span>{{ row.label }}</span>
            <span v-if="!hasIncome" class="row-value">
              {{ formatMoney(row.series[0]!.value, 'EUR', locale) }}
            </span>
          </div>
          <div v-for="series in row.series" :key="series.name" class="chart-series">
            <div class="chart-track" :class="{ signed: scale.signed }" aria-hidden="true">
              <span class="chart-bar" :class="series.name" :style="barStyle(series.value)" />
            </div>
            <span v-if="hasIncome" class="row-value">
              <span class="monet-visually-hidden">{{ t(`reporting.${series.name}`) }}</span>
              {{ formatMoney(series.value, 'EUR', locale) }}
            </span>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.report-chart {
  min-width: 0;
  display: grid;
  gap: .8rem;
  border-block-start: 1px solid var(--monet-divider);
  padding-block-start: .85rem;
}
.chart-legend,
.chart-legend > span,
.chart-series,
.row-heading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.chart-legend {
  gap: 1.25rem;
  flex-wrap: wrap;
  font-size: 0.875rem;
}
.chart-key {
  inline-size: 0.625rem;
  block-size: 0.625rem;
  border-radius: 2px;
}
.chart-rows {
  display: grid;
  gap: 0.9rem;
  list-style: none;
  margin: 0;
  padding: 0;
}
.chart-row {
  min-width: 0;
}
.row-heading {
  align-items: baseline;
  justify-content: space-between;
  overflow-wrap: anywhere;
  font-weight: 500;
}
.row-value {
  font-variant-numeric: tabular-nums;
  text-align: end;
  flex-shrink: 0;
}
.chart-series {
  margin-block-start: 0.25rem;
  font-size: 0.875rem;
}
.chart-series > .row-value {
  inline-size: clamp(6.5rem, 23%, 10rem);
  overflow-wrap: anywhere;
}
.chart-track {
  background: var(--monet-selection);
  border-radius: 4px;
  flex: 1 1 auto;
  height: 0.5rem;
  position: relative;
}
.chart-track.signed::after {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline-start: 50%;
  border-inline-start: 1px solid var(--monet-control-border);
}
.chart-bar {
  position: absolute;
  border-radius: inherit;
  block-size: 100%;
}
.income {
  background-color: var(--monet-success);
}
.expense {
  background-color: var(--monet-accent);
}
</style>
