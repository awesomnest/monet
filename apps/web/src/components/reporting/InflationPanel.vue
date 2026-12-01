<script setup lang="ts">
import type { LineSeriesOption } from 'echarts/charts'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { InflationCategoryRow, InflationPreset, InflationProductRow, InflationReport } from '@/api/reporting'
import type { Category } from '@/api/types'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { categoryPaths } from '@/utils/categories'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'

const Plot = defineAsyncComponent(() => import('./ReportPlot.vue'))

const props = defineProps<{
  categories: Category[]
  merchants: { id: string; name: string }[]
}>()

const { t, locale, n } = useI18n()

type PresetChoice = Exclude<InflationPreset, 'custom'>
const preset = ref<PresetChoice>('yoy')
const categoryId = ref<string | null>(null)
const merchantId = ref<string | null>(null)
const data = ref<InflationReport | null>(null)
const loading = ref(false)
const error = ref('')
const retry = ref(0)
const selectedIndex = ref<number | null>(null)

const presetChoices = computed<{ value: PresetChoice; title: string }[]>(() => [
  { value: 'yoy', title: t('reporting.inflationView.presets.yoy') },
  { value: 'halfYear', title: t('reporting.inflationView.presets.halfYear') },
  { value: 'quarter', title: t('reporting.inflationView.presets.quarter') },
])

const categoryChoices = computed(() => categoryPaths(props.categories, locale.value))
const merchantChoices = computed(() => props.merchants.map(({ id, name }) => ({ value: id, title: name })))

const monthFormatter = computed(
  () =>
    new Intl.DateTimeFormat(locale.value === 'sk' ? 'sk-SK' : 'en-GB', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }),
)
const formatMonth = (ym: string) => monthFormatter.value.format(new Date(`${ym}-01T00:00:00Z`))

const moneyEur = (value: string) => formatMoney(value, 'EUR', locale.value)
const signedPct = (value: string) => (value.startsWith('-') || value === '0.0' || value === '0.00' ? `${value}%` : `+${value}%`)
const unitPriceText = (price: string, unit: 'KG' | 'L' | 'PIECE') =>
  `${formatMoney(price, 'EUR', locale.value)} / ${t(`catalogue.units.${unit}`)}`

const queryString = computed(() => {
  const params = new URLSearchParams({ preset: preset.value })
  if (categoryId.value) params.set('categoryId', categoryId.value)
  if (merchantId.value) params.set('merchantId', merchantId.value)
  return params.toString()
})

watch(
  [queryString, retry],
  async ([query], _prev, cleanup) => {
    data.value = null
    selectedIndex.value = null
    error.value = ''
    loading.value = true
    let active = true
    cleanup(() => {
      active = false
    })
    try {
      const result = await api<InflationReport>('GET', `/reports/inflation?${query}`)
      if (active) data.value = result
    } catch (cause) {
      if (active) error.value = errorText(cause, t)
    } finally {
      if (active) loading.value = false
    }
  },
  { immediate: true },
)

const selectedPoint = computed(() => {
  const series = data.value?.series
  if (!series?.length) return null
  const idx = selectedIndex.value ?? series.length - 1
  return series[idx] ?? series[series.length - 1] ?? null
})

function pctSign(raw: string | null): 'up' | 'down' | 'flat' {
  if (!raw || raw === '0.0' || raw === '0.00') return 'flat'
  return raw.startsWith('-') ? 'down' : 'up'
}

function categoryName(row: InflationCategoryRow): string {
  return (locale.value === 'sk' ? row.nameSk : row.nameEn) ?? t('reporting.unassigned.category')
}

function productTitle(row: InflationProductRow): string {
  return row.brandName ? `${row.brandName} · ${row.productName}` : row.productName
}

const chartOptions = computed(() => {
  const series = data.value?.series ?? []
  const values = series.map((p) => Number(p.indexValue))
  const minVal = values.length ? Math.min(98, ...values) : 95
  const maxVal = values.length ? Math.max(102, ...values) : 105
  const pad = Math.max(1, (maxVal - minVal) * 0.15)

  const line: LineSeriesOption = {
    name: 'index',
    type: 'line',
    smooth: false,
    symbol: 'circle',
    symbolSize: 6,
    lineStyle: { color: '#ff750c', width: 3 },
    itemStyle: { color: '#ff750c' },
    data: values,
  }
  const baseline: LineSeriesOption = {
    name: 'base',
    type: 'line',
    symbol: 'none',
    silent: true,
    lineStyle: { color: '#868e95', width: 1, type: 'dashed' },
    data: series.map(() => 100),
  }

  return {
    grid: { top: 14, right: 16, bottom: 26, left: 16 },
    xAxis: {
      type: 'category' as const,
      data: series.map((p) => formatMonth(p.month)),
      axisLine: { lineStyle: { color: '#868e95' } },
      axisTick: { show: false },
      axisLabel: { color: '#6c757d', fontSize: 11 },
    },
    yAxis: {
      type: 'value' as const,
      min: Math.floor(minVal - pad),
      max: Math.ceil(maxVal + pad),
      show: false,
    },
    series: [baseline, line],
  }
})
</script>

<template>
  <section class="inflation-panel">
    <div class="inf-controls">
      <UiSelect v-model="preset" :items="presetChoices" :label="t('reporting.inflationView.comparisonWindow')" />
      <UiPicker
        v-if="categoryChoices.length"
        v-model="categoryId"
        :items="categoryChoices"
        :label="t('reporting.categoryId')"
        clearable
      />
      <UiPicker
        v-if="merchantChoices.length"
        v-model="merchantId"
        :items="merchantChoices"
        :label="t('reporting.merchantId')"
        clearable
      />
    </div>

    <div v-if="error" class="monet-notice monet-notice--error">
      <p role="alert">{{ error }}</p>
      <button type="button" class="monet-button" @click="retry++">{{ t('common.reload') }}</button>
    </div>
    <p v-if="loading" class="monet-muted" role="status">{{ t('common.loading') }}</p>

    <template v-if="data">
      <p class="monet-muted inf-window">
        {{
          t('reporting.inflationView.comparingPeriods', {
            base: `${formatMonth(data.base.from)} – ${formatMonth(data.base.to)}`,
            compare: `${formatMonth(data.compare.from)} – ${formatMonth(data.compare.to)}`,
          })
        }}
      </p>

      <p v-if="data.summary.inflationPct === null" class="monet-notice" role="status">
        {{ t('reporting.inflationView.noMatches') }}
      </p>

      <template v-else>
        <dl class="inf-kpis">
          <div>
            <dt>{{ t('reporting.inflation') }}</dt>
            <dd class="monet-number" :class="`inf-sign--${pctSign(data.summary.inflationPct)}`">
              {{ signedPct(data.summary.inflationPct) }}
            </dd>
            <dd class="monet-muted inf-sub">{{ t('reporting.inflationView.weightedBasket') }}</dd>
          </div>
          <div>
            <dt>{{ t('reporting.inflationView.indexLabel') }}</dt>
            <dd class="monet-number">{{ data.summary.indexValue }}</dd>
            <dd class="monet-muted inf-sub">{{ t('reporting.inflationView.base100') }}</dd>
          </div>
          <div>
            <dt>{{ t('reporting.inflationView.matchedProducts') }}</dt>
            <dd class="monet-number">{{ n(data.summary.matchedProductCount) }}</dd>
            <dd class="monet-muted inf-sub">
              {{ moneyEur(data.summary.compareBasketSpendEur) }}
            </dd>
          </div>
          <div>
            <dt>{{ t('reporting.inflationView.coverage') }}</dt>
            <dd class="monet-number">{{ data.summary.coveragePct }}%</dd>
            <dd class="monet-muted inf-sub">
              {{ t('reporting.inflationView.ofMappedSpend', { total: moneyEur(data.summary.totalMappedCompareSpendEur) }) }}
            </dd>
          </div>
        </dl>

        <section v-if="data.series.length" class="inf-section">
          <h2>{{ t('reporting.inflationView.trend') }}</h2>
          <Plot
            :options="chartOptions"
            :height="210"
            @select="(index) => { selectedIndex = index }"
          />
          <div v-if="selectedPoint" class="inf-selection" role="status">
            <strong>{{ formatMonth(selectedPoint.month) }}</strong>
            <span>{{ t('reporting.inflationView.indexLabel') }}: <strong class="monet-number">{{ selectedPoint.indexValue }}</strong></span>
            <span>
              {{ t('reporting.change') }}:
              <strong class="monet-number" :class="`inf-sign--${pctSign(selectedPoint.inflationPct)}`">
                {{ signedPct(selectedPoint.inflationPct) }}
              </strong>
            </span>
            <span class="monet-muted">
              {{ t('reporting.inflationView.observedInMonth', { count: selectedPoint.observedProductCount }) }}
            </span>
          </div>
          <div class="inf-months" role="list">
            <button
              v-for="(point, index) in data.series"
              :key="point.month"
              type="button"
              class="inf-month-chip"
              :aria-pressed="selectedPoint?.month === point.month"
              @click="selectedIndex = index"
            >
              <span>{{ formatMonth(point.month) }}</span>
              <strong class="monet-number">{{ point.indexValue }}</strong>
            </button>
          </div>
        </section>

        <section v-if="data.categories.length" class="inf-section">
          <h2>{{ t('reporting.inflationView.byCategory') }}</h2>
          <ul class="inf-list" role="list">
            <li v-for="cat in data.categories" :key="cat.categoryId ?? 'uncategorized'" class="inf-row">
              <div class="inf-row__main">
                <strong>{{ categoryName(cat) }}</strong>
                <span class="monet-muted inf-row__meta">
                  {{ t('reporting.inflationView.categoryMeta', { count: cat.matchedProductCount, base: moneyEur(cat.baseSpendEur), compare: moneyEur(cat.compareSpendEur) }) }}
                </span>
              </div>
              <strong class="monet-number" :class="`inf-sign--${pctSign(cat.inflationPct)}`">
                {{ signedPct(cat.inflationPct) }}
              </strong>
            </li>
          </ul>
        </section>

        <div class="inf-columns">
          <section class="inf-section">
            <h2>{{ t('reporting.inflationView.topDrivers') }}</h2>
            <p v-if="!data.topDrivers.length" class="monet-muted">{{ t('reporting.inflationView.noneInGroup') }}</p>
            <ul v-else class="inf-list" role="list">
              <li v-for="row in data.topDrivers" :key="`${row.productId}:${row.unit}`" class="inf-row">
                <div class="inf-row__main">
                  <RouterLink :to="{ name: 'product-prices', params: { id: row.productId } }" class="report-link">
                    {{ productTitle(row) }}
                  </RouterLink>
                  <span class="monet-muted inf-row__meta">
                    {{ unitPriceText(row.baseUnitPrice, row.unit) }} → {{ unitPriceText(row.compareUnitPrice, row.unit) }}
                    · {{ t('reporting.inflationView.weight', { pct: row.weightPct }) }}
                  </span>
                </div>
                <strong class="monet-number inf-sign--up">{{ signedPct(row.changePct) }}</strong>
              </li>
            </ul>
          </section>

          <section class="inf-section">
            <h2>{{ t('reporting.inflationView.topDrops') }}</h2>
            <p v-if="!data.topDrops.length" class="monet-muted">{{ t('reporting.inflationView.noneInGroup') }}</p>
            <ul v-else class="inf-list" role="list">
              <li v-for="row in data.topDrops" :key="`${row.productId}:${row.unit}`" class="inf-row">
                <div class="inf-row__main">
                  <RouterLink :to="{ name: 'product-prices', params: { id: row.productId } }" class="report-link">
                    {{ productTitle(row) }}
                  </RouterLink>
                  <span class="monet-muted inf-row__meta">
                    {{ unitPriceText(row.baseUnitPrice, row.unit) }} → {{ unitPriceText(row.compareUnitPrice, row.unit) }}
                    · {{ t('reporting.inflationView.weight', { pct: row.weightPct }) }}
                  </span>
                </div>
                <strong class="monet-number inf-sign--down">{{ signedPct(row.changePct) }}</strong>
              </li>
            </ul>
          </section>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.inflation-panel { display: grid; gap: 1.15rem; min-width: 0; }
.inflation-panel :is(h2, p, dl, dd, ul) { margin: 0; }
.inf-controls { display: flex; flex-wrap: wrap; align-items: end; gap: .65rem; }
.inf-controls > :deep(.monet-control) { flex: 0 1 14rem; min-width: 11rem; }
.inf-window { font-size: .9rem; }

.inf-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-block: 1px solid var(--monet-divider); }
.inf-kpis > div { display: grid; gap: .25rem; align-content: start; padding: .8rem; min-width: 0; }
.inf-kpis > div + div { border-inline-start: 1px solid var(--monet-divider); }
.inf-kpis dt { color: var(--monet-muted); font-size: .82rem; letter-spacing: .05em; text-transform: uppercase; }
.inf-kpis dd:first-of-type { font-size: clamp(1rem, 2.2vw, 1.75rem); font-weight: 700; letter-spacing: -.02em; }
.inf-sub { font-size: .8rem; }
.inf-sign--up { color: var(--monet-error); }
.inf-sign--down { color: var(--monet-success); }

.inf-section { display: grid; gap: .7rem; min-width: 0; align-content: start; }
.inf-selection { display: flex; flex-wrap: wrap; gap: .35rem 1.1rem; padding: .55rem .75rem; border-inline-start: 3px solid var(--monet-signal); background: var(--monet-surface); font-size: .9rem; }
.inf-months { display: flex; flex-wrap: wrap; gap: .35rem; }
.inf-month-chip { display: inline-flex; align-items: center; gap: .45rem; padding: .28rem .55rem; border: 1px solid var(--monet-divider); background: transparent; color: inherit; font: inherit; font-size: .82rem; cursor: pointer; }
.inf-month-chip:hover, .inf-month-chip[aria-pressed='true'] { background: var(--monet-selection); border-color: var(--monet-accent); }

.inf-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
.inf-list { list-style: none; padding: 0; border: 1px solid var(--monet-divider); background: var(--monet-surface); }
.inf-row { display: flex; justify-content: space-between; align-items: center; gap: .75rem; padding: .55rem .85rem; }
.inf-row + .inf-row { border-block-start: 1px solid var(--monet-divider); }
.inf-row__main { display: grid; gap: .15rem; min-width: 0; }
.inf-row__meta { font-size: .82rem; }
.report-link { color: var(--monet-accent); text-underline-offset: .2em; justify-self: start; font-weight: 500; }

@media (max-width: 900px) {
  .inf-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .inf-kpis > div:nth-child(3) { border-inline-start: 0; border-block-start: 1px solid var(--monet-divider); }
  .inf-kpis > div:nth-child(4) { border-block-start: 1px solid var(--monet-divider); }
  .inf-columns { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .inf-kpis { grid-template-columns: minmax(0, 1fr); }
  .inf-kpis > div + div { border-inline-start: 0; border-block-start: 1px solid var(--monet-divider); }
}
</style>
