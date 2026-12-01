<script setup lang="ts">
import type { BarSeriesOption } from 'echarts/charts'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { AnalyticsReport, AnalyticsYoyCategoryRow } from '@/api/reporting'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'
import { reportCents } from './reporting-values'

const Plot = defineAsyncComponent(() => import('./ReportPlot.vue'))

const props = defineProps<{ persons: { id: string; name: string }[] }>()
const { t, locale, n } = useI18n()

type MonthsChoice = '6' | '12' | '24'
type BasketDaysChoice = '90' | '180' | '365'

const months = ref<MonthsChoice>('12')
const basketDays = ref<BasketDaysChoice>('180')
const personId = ref<string | null>(null)
const data = ref<AnalyticsReport | null>(null)
const loading = ref(false)
const error = ref('')
const retry = ref(0)

const monthsChoices = computed<{ value: MonthsChoice; title: string }[]>(() => [
  { value: '6', title: t('reporting.netWorthView.rangeMonths', { count: 6 }) },
  { value: '12', title: t('reporting.netWorthView.rangeMonths', { count: 12 }) },
  { value: '24', title: t('reporting.netWorthView.rangeMonths', { count: 24 }) },
])

const basketChoices = computed<{ value: BasketDaysChoice; title: string }[]>(() => [
  { value: '90', title: t('reporting.analyticsView.basketDaysOption', { days: 90 }) },
  { value: '180', title: t('reporting.analyticsView.basketDaysOption', { days: 180 }) },
  { value: '365', title: t('reporting.analyticsView.basketDaysOption', { days: 365 }) },
])

const personChoices = computed(() => props.persons.map(({ id, name }) => ({ value: id, title: name })))

const moneyEur = (value: string | null) => (value === null ? t('common.none') : formatMoney(value, 'EUR', locale.value))
const signedEur = (value: string) => {
  const cents = reportCents(value)
  return (cents > 0n ? '+' : '') + formatMoney(value, 'EUR', locale.value)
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
  const params = new URLSearchParams({ months: months.value, basketDays: basketDays.value })
  if (personId.value) params.set('personId', personId.value)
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
      const result = await api<AnalyticsReport>('GET', `/reports/analytics?${query}`)
      if (active) data.value = result
    } catch (cause) {
      if (active) error.value = errorText(cause, t)
    } finally {
      if (active) loading.value = false
    }
  },
  { immediate: true },
)

function categoryLabel(row: AnalyticsYoyCategoryRow): string {
  return (locale.value === 'sk' ? row.nameSk : row.nameEn) ?? t('reporting.unassigned.category')
}

const savingsChartOptions = computed(() => {
  const series = data.value?.financialHealth.series ?? []
  const values = series.map((p) => (p.savingsRatePct === null ? 0 : Number(p.savingsRatePct)))
  const minVal = Math.min(0, ...values)
  const maxVal = Math.max(25, ...values)

  const bar: BarSeriesOption = {
    name: 'savingsRate',
    type: 'bar',
    data: series.map((p) => {
      const val = p.savingsRatePct === null ? 0 : Number(p.savingsRatePct)
      return {
        value: val,
        itemStyle: { color: val >= 0 ? '#2e7d5b' : '#b6635c' },
      }
    }),
  }

  return {
    grid: { top: 14, right: 14, bottom: 26, left: 14 },
    xAxis: {
      type: 'category' as const,
      data: series.map((p) => formatMonth(p.month)),
      axisLine: { lineStyle: { color: '#868e95' } },
      axisTick: { show: false },
      axisLabel: { color: '#6c757d', fontSize: 11 },
    },
    yAxis: {
      type: 'value' as const,
      min: Math.floor(minVal - 5),
      max: Math.ceil(maxVal + 5),
      show: false,
    },
    series: [bar],
  }
})
</script>

<template>
  <section class="analytics-panel">
    <div class="an-controls">
      <UiSelect v-model="months" :items="monthsChoices" :label="t('reporting.netWorthView.range')" />
      <UiSelect v-model="basketDays" :items="basketChoices" :label="t('reporting.analyticsView.basketLookback')" />
      <UiPicker
        v-if="personChoices.length"
        v-model="personId"
        :items="personChoices"
        :label="t('reporting.netWorthView.owner')"
        clearable
      />
    </div>

    <div v-if="error" class="monet-notice monet-notice--error">
      <p role="alert">{{ error }}</p>
      <button type="button" class="monet-button" @click="retry++">{{ t('common.reload') }}</button>
    </div>
    <p v-if="loading" class="monet-muted" role="status">{{ t('common.loading') }}</p>

    <template v-if="data">
      <p v-if="data.financialHealth.missingCurrencies.length" class="monet-notice monet-notice--error" role="status">
        {{ t('reporting.missingRates', { currencies: data.financialHealth.missingCurrencies.join(', ') }) }}
      </p>

      <!-- 1. Financial Health & Savings Rate -->
      <section class="an-section">
        <h2>{{ t('reporting.analyticsView.healthHeading') }}</h2>
        <dl class="an-kpis">
          <div>
            <dt>{{ t('reporting.analyticsView.savingsRate') }}</dt>
            <dd
              class="monet-number"
              :class="{
                positive: data.financialHealth.averageSavingsRatePct !== null && !data.financialHealth.averageSavingsRatePct.startsWith('-'),
                deficit: data.financialHealth.averageSavingsRatePct !== null && data.financialHealth.averageSavingsRatePct.startsWith('-'),
              }"
            >
              {{ data.financialHealth.averageSavingsRatePct === null ? t('common.none') : `${data.financialHealth.averageSavingsRatePct}%` }}
            </dd>
            <dd class="monet-muted an-sub">
              {{ t('reporting.analyticsView.savedOfIncome', { saved: signedEur(data.financialHealth.totalSavedEur), income: moneyEur(data.financialHealth.totalIncomeEur) }) }}
            </dd>
          </div>
          <div>
            <dt>{{ t('reporting.analyticsView.emergencyRunway') }}</dt>
            <dd class="monet-number">
              {{
                data.financialHealth.emergencyRunwayMonths === null
                  ? t('common.none')
                  : t('reporting.analyticsView.runwayMonths', { months: data.financialHealth.emergencyRunwayMonths })
              }}
            </dd>
            <dd class="monet-muted an-sub">
              {{ t('reporting.analyticsView.liquidOverAvg', { liquid: moneyEur(data.financialHealth.liquidAssetsEur), avg: moneyEur(data.financialHealth.avgMonthlyExpenseEur) }) }}
            </dd>
          </div>
          <div>
            <dt>{{ t('reporting.analyticsView.avgMonthlySpend') }}</dt>
            <dd class="monet-number">{{ moneyEur(data.financialHealth.avgMonthlyExpenseEur) }}</dd>
            <dd class="monet-muted an-sub">{{ t('reporting.analyticsView.completedMonthsBasis') }}</dd>
          </div>
        </dl>

        <Plot v-if="data.financialHealth.series.length" :options="savingsChartOptions" :height="190" />
      </section>

      <!-- 2. Cross-Shop Basket Comparison -->
      <section class="an-section">
        <h2>{{ t('reporting.analyticsView.shopBasketHeading') }}</h2>
        <p v-if="!data.shopBasket.shops.length" class="monet-muted">
          {{ t('reporting.analyticsView.noSharedBasket') }}
        </p>
        <template v-else>
          <p class="monet-muted">
            {{
              t('reporting.analyticsView.basketSummary', {
                count: n(data.shopBasket.sharedItemCount),
                savings: moneyEur(data.shopBasket.maxSavingsEur),
              })
            }}
          </p>
          <ul class="an-list" role="list">
            <li v-for="shop in data.shopBasket.shops" :key="shop.merchantId" class="an-row">
              <div class="an-row__main">
                <span class="an-row__title">
                  <strong>{{ shop.merchantName }}</strong>
                  <span v-if="shop.merchantId === data.shopBasket.cheapestMerchantId" class="an-badge an-badge--best">
                    {{ t('reporting.analyticsView.cheapest') }}
                  </span>
                </span>
                <span class="monet-muted an-row__meta">
                  {{ t('reporting.analyticsView.latestObs', { date: shop.latestObservationDate }) }}
                </span>
              </div>
              <div class="an-row__right">
                <strong class="monet-number">{{ moneyEur(shop.basketTotalEur) }}</strong>
                <span v-if="shop.deltaVsCheapestEur !== '0.00'" class="monet-muted monet-number an-row__meta">
                  +{{ moneyEur(shop.deltaVsCheapestEur) }} (+{{ shop.deltaPctVsCheapest }}%)
                </span>
              </div>
            </li>
          </ul>
        </template>
      </section>

      <!-- 3. Year-over-Year & Volume vs. Price -->
      <section class="an-section">
        <h2>{{ t('reporting.analyticsView.yoyHeading') }}</h2>
        <p class="monet-muted">
          {{
            t('reporting.inflationView.comparingPeriods', {
              base: `${formatMonth(data.yoy.prior.from)} – ${formatMonth(data.yoy.prior.to)}`,
              compare: `${formatMonth(data.yoy.current.from)} – ${formatMonth(data.yoy.current.to)}`,
            })
          }}
        </p>

        <div class="an-columns">
          <div class="an-section">
            <h3>{{ t('reporting.analyticsView.yoyCategories') }}</h3>
            <p v-if="!data.yoy.categories.length" class="monet-muted">{{ t('reporting.empty') }}</p>
            <ul v-else class="an-list" role="list">
              <li v-for="cat in data.yoy.categories" :key="cat.categoryId ?? 'uncategorized'" class="an-row">
                <div class="an-row__main">
                  <strong>{{ categoryLabel(cat) }}</strong>
                  <span class="monet-muted an-row__meta">
                    {{ moneyEur(cat.priorEur) }} → {{ moneyEur(cat.currentEur) }}
                  </span>
                </div>
                <div class="an-row__right">
                  <strong
                    class="monet-number"
                    :class="{
                      deficit: reportCents(cat.changeEur) > 0n,
                      positive: reportCents(cat.changeEur) < 0n,
                    }"
                  >
                    {{ signedEur(cat.changeEur) }}
                  </strong>
                  <span v-if="cat.changePct !== null" class="monet-muted an-row__meta">
                    {{ cat.changePct.startsWith('-') ? `${cat.changePct}%` : `+${cat.changePct}%` }}
                  </span>
                </div>
              </li>
            </ul>
          </div>

          <div class="an-section">
            <h3>{{ t('reporting.analyticsView.volumeVsPrice') }}</h3>
            <p v-if="!data.yoy.volumeVsPrice.products.length" class="monet-muted">
              {{ t('reporting.analyticsView.noVolumePrice') }}
            </p>
            <template v-else>
              <p class="an-summary-bar">
                {{
                  t('reporting.analyticsView.vpTotals', {
                    delta: signedEur(data.yoy.volumeVsPrice.totalSpendDeltaEur),
                    price: signedEur(data.yoy.volumeVsPrice.totalPriceEffectEur),
                    volume: signedEur(data.yoy.volumeVsPrice.totalVolumeEffectEur),
                  })
                }}
              </p>
              <ul class="an-list" role="list">
                <li v-for="prod in data.yoy.volumeVsPrice.products" :key="`${prod.productId}:${prod.unit}`" class="an-row">
                  <div class="an-row__main">
                    <RouterLink :to="{ name: 'product-prices', params: { id: prod.productId } }" class="report-link">
                      {{ prod.brandName ? `${prod.brandName} · ${prod.productName}` : prod.productName }}
                    </RouterLink>
                    <span class="monet-muted an-row__meta">
                      {{
                        t('reporting.analyticsView.vpBreakdown', {
                          price: signedEur(prod.priceEffectEur),
                          volume: signedEur(prod.volumeEffectEur),
                        })
                      }}
                    </span>
                  </div>
                  <strong
                    class="monet-number"
                    :class="{
                      deficit: reportCents(prod.spendDeltaEur) > 0n,
                      positive: reportCents(prod.spendDeltaEur) < 0n,
                    }"
                  >
                    {{ signedEur(prod.spendDeltaEur) }}
                  </strong>
                </li>
              </ul>
            </template>
          </div>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.analytics-panel { display: grid; gap: 1.25rem; min-width: 0; }
.analytics-panel :is(h2, h3, p, dl, dd, ul) { margin: 0; }
.an-controls { display: flex; flex-wrap: wrap; align-items: end; gap: .65rem; }
.an-controls > :deep(.monet-control) { flex: 0 1 14rem; min-width: 11rem; }

.an-section { display: grid; gap: .7rem; min-width: 0; align-content: start; }
.an-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-block: 1px solid var(--monet-divider); }
.an-kpis > div { display: grid; gap: .25rem; align-content: start; padding: .8rem; min-width: 0; }
.an-kpis > div + div { border-inline-start: 1px solid var(--monet-divider); }
.an-kpis dt { color: var(--monet-muted); font-size: .82rem; letter-spacing: .05em; text-transform: uppercase; }
.an-kpis dd:first-of-type { font-size: clamp(1rem, 2.2vw, 1.75rem); font-weight: 700; letter-spacing: -.02em; }
.an-sub { font-size: .8rem; }
.positive { color: var(--monet-success); }
.deficit { color: var(--monet-error); }

.an-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
.an-summary-bar { padding: .5rem .75rem; border-inline-start: 3px solid var(--monet-signal); background: var(--monet-surface); font-size: .88rem; }
.an-list { list-style: none; padding: 0; border: 1px solid var(--monet-divider); background: var(--monet-surface); }
.an-row { display: flex; justify-content: space-between; align-items: center; gap: .75rem; padding: .55rem .85rem; }
.an-row + .an-row { border-block-start: 1px solid var(--monet-divider); }
.an-row__main { display: grid; gap: .16rem; min-width: 0; }
.an-row__title { display: flex; flex-wrap: wrap; align-items: center; gap: .45rem; }
.an-row__meta { font-size: .82rem; }
.an-row__right { display: grid; justify-items: end; flex-shrink: 0; }
.an-badge { font-size: .74rem; padding: .1rem .4rem; border: 1px solid var(--monet-divider); background: var(--monet-selection); }
.an-badge--best { border-color: var(--monet-success); color: var(--monet-success); }
.report-link { color: var(--monet-accent); text-underline-offset: .2em; justify-self: start; font-weight: 500; }

@media (max-width: 900px) {
  .an-kpis, .an-columns { grid-template-columns: minmax(0, 1fr); }
  .an-kpis > div + div { border-inline-start: 0; border-block-start: 1px solid var(--monet-divider); }
}
</style>
