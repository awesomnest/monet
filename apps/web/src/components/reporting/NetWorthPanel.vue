<script setup lang="ts">
import type { LineSeriesOption } from 'echarts/charts'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { NetWorthAccountSnapshot, NetWorthReport, NetWorthSeriesPoint } from '@/api/reporting'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'
import { formatMoney, fromMoneyCents } from '@/utils/money'
import { currentMonth, magnitude, ratio, reportCents, shiftMonth } from './reporting-values'

const Plot = defineAsyncComponent(() => import('./ReportPlot.vue'))

const props = defineProps<{ persons: { id: string; name: string }[] }>()
const { t, locale } = useI18n()

type RangeMonths = '6' | '12' | '24' | '36'
const rangeMonths = ref<RangeMonths>('12')
const personId = ref<string | null>(null)
const data = ref<NetWorthReport | null>(null)
const loading = ref(false)
const error = ref('')
const retry = ref(0)
const selectedIndex = ref<number | null>(null)

const rangeChoices = computed<{ value: RangeMonths; title: string }[]>(() => [
  { value: '6', title: t('reporting.netWorthView.rangeMonths', { count: 6 }) },
  { value: '12', title: t('reporting.netWorthView.rangeMonths', { count: 12 }) },
  { value: '24', title: t('reporting.netWorthView.rangeMonths', { count: 24 }) },
  { value: '36', title: t('reporting.netWorthView.rangeMonths', { count: 36 }) },
])

const personChoices = computed(() => props.persons.map(({ id, name }) => ({ value: id, title: name })))

const moneyEur = (value: string | null) => (value === null ? t('common.none') : formatMoney(value, 'EUR', locale.value))
const signedEur = (cents: bigint) => (cents > 0n ? '+' : '') + formatMoney(fromMoneyCents(cents), 'EUR', locale.value)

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
  const to = currentMonth()
  const count = Number(rangeMonths.value)
  const from = shiftMonth(to, -(count - 1))
  const params = new URLSearchParams({ from, to })
  if (personId.value) params.set('personId', personId.value)
  return params.toString()
})

watch(
  [queryString, retry],
  async ([query], _previous, cleanup) => {
    data.value = null
    selectedIndex.value = null
    error.value = ''
    loading.value = true
    let active = true
    cleanup(() => {
      active = false
    })
    try {
      const result = await api<NetWorthReport>('GET', `/reports/net-worth?${query}`)
      if (active) data.value = result
    } catch (cause) {
      if (active) error.value = errorText(cause, t)
    } finally {
      if (active) loading.value = false
    }
  },
  { immediate: true },
)

const missingCurrencies = computed(() => {
  if (!data.value) return []
  const set = new Set<string>(data.value.current.missingCurrencies)
  for (const point of data.value.series) {
    for (const currency of point.missingCurrencies) set.add(currency)
  }
  return [...set].sort()
})

const periodDelta = computed<bigint | null>(() => {
  const series = data.value?.series
  if (!series || series.length < 2) return null
  const first = series.find((p) => p.netWorthEur !== null)?.netWorthEur ?? null
  const last = [...series].reverse().find((p) => p.netWorthEur !== null)?.netWorthEur ?? null
  if (first === null || last === null) return null
  return reportCents(last) - reportCents(first)
})

const selectedPoint = computed<NetWorthSeriesPoint | null>(() => {
  const series = data.value?.series
  if (!series?.length) return null
  const index = selectedIndex.value ?? series.length - 1
  return series[index] ?? series[series.length - 1] ?? null
})

const chartOptions = computed(() => {
  const series = data.value?.series ?? []
  let maxAbs = 0n
  let hasNegative = false
  for (const point of series) {
    for (const raw of [point.netWorthEur, point.assetsEur, point.liabilitiesEur]) {
      if (raw === null) continue
      const cents = reportCents(raw)
      if (cents < 0n) hasNegative = true
      if (magnitude(cents) > maxAbs) maxAbs = magnitude(cents)
    }
  }
  const scale = maxAbs === 0n ? 100n : maxAbs
  const toPlot = (raw: string | null) => (raw === null ? null : ratio(reportCents(raw), scale))

  const lines: LineSeriesOption[] = [
    {
      name: 'assets',
      type: 'line',
      smooth: false,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { color: '#2e7d5b', width: 2 },
      itemStyle: { color: '#2e7d5b' },
      data: series.map((p) => toPlot(p.assetsEur)),
    },
    {
      name: 'liabilities',
      type: 'line',
      smooth: false,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { color: '#b6635c', width: 2, type: 'dashed' },
      itemStyle: { color: '#b6635c' },
      data: series.map((p) => toPlot(p.liabilitiesEur)),
    },
    {
      name: 'netWorth',
      type: 'line',
      smooth: false,
      symbol: 'circle',
      symbolSize: 7,
      lineStyle: { color: '#ff750c', width: 3 },
      itemStyle: { color: '#ff750c' },
      data: series.map((p) => toPlot(p.netWorthEur)),
    },
  ]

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
      min: hasNegative ? -1.05 : 0,
      max: 1.05,
      show: false,
    },
    series: lines,
  }
})

const groups = computed(() => {
  const current = data.value?.current
  if (!current) return []
  const all = current.accounts
  const list = [
    {
      key: 'liquid' as const,
      title: t('reporting.netWorthView.liquid'),
      total: current.liquidEur,
      accounts: all.filter((a) => a.type === 'BANK' || a.type === 'CASH' || a.type === 'SAVINGS'),
    },
    {
      key: 'investments' as const,
      title: t('reporting.netWorthView.investments'),
      total: current.investmentsEur,
      accounts: all.filter((a) => a.type === 'INVESTMENT'),
    },
    {
      key: 'creditCards' as const,
      title: t('reporting.netWorthView.creditCards'),
      total: current.creditCardsEur,
      accounts: all.filter((a) => a.type === 'CREDIT_CARD'),
    },
    {
      key: 'loans' as const,
      title: t('reporting.netWorthView.loans'),
      total: current.loansEur,
      accounts: all.filter((a) => a.type === 'LOAN'),
    },
  ]
  return list.filter((g) => g.accounts.length > 0)
})

function loanPayoffPct(account: NetWorthAccountSnapshot): number | null {
  const original = account.loan?.originalPrincipal
  if (!original) return null
  const orig = reportCents(original)
  if (orig <= 0n) return null
  const bal = reportCents(account.balance)
  const remaining = bal < 0n ? -bal : 0n
  if (remaining >= orig) return 0
  if (remaining === 0n) return 100
  return Number(((orig - remaining) * 100n) / orig)
}

function investmentGainSign(raw: string | null): 'positive' | 'negative' | 'neutral' {
  if (!raw) return 'neutral'
  const cents = reportCents(raw)
  return cents > 0n ? 'positive' : cents < 0n ? 'negative' : 'neutral'
}
</script>

<template>
  <section class="net-worth">
    <div class="nw-controls">
      <UiSelect v-model="rangeMonths" :items="rangeChoices" :label="t('reporting.netWorthView.range')" />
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
      <p v-if="missingCurrencies.length" class="monet-notice monet-notice--error" role="status">
        {{ t('reporting.missingRates', { currencies: missingCurrencies.join(', ') }) }}
      </p>

      <dl class="nw-kpis">
        <div>
          <dt>{{ t('reporting.netWorth') }}</dt>
          <dd
            class="monet-number"
            :class="{ deficit: data.current.netWorthEur !== null && reportCents(data.current.netWorthEur) < 0n }"
          >
            {{ moneyEur(data.current.netWorthEur) }}
          </dd>
          <dd class="monet-muted nw-sub">{{ t('reporting.netWorthView.asOf', { date: data.current.date }) }}</dd>
        </div>
        <div>
          <dt>{{ t('reporting.netWorthView.assets') }}</dt>
          <dd class="monet-number">{{ moneyEur(data.current.assetsEur) }}</dd>
          <dd v-if="data.current.liquidEur !== null && data.current.investmentsEur !== null" class="monet-muted nw-sub">
            {{
              t('reporting.netWorthView.assetsBreakdown', {
                liquid: moneyEur(data.current.liquidEur),
                investments: moneyEur(data.current.investmentsEur),
              })
            }}
          </dd>
        </div>
        <div>
          <dt>{{ t('reporting.netWorthView.liabilities') }}</dt>
          <dd class="monet-number">{{ moneyEur(data.current.liabilitiesEur) }}</dd>
          <dd
            v-if="data.current.creditCardsEur !== null && data.current.loansEur !== null"
            class="monet-muted nw-sub"
          >
            {{
              t('reporting.netWorthView.liabilitiesBreakdown', {
                cards: moneyEur(fromMoneyCents(magnitude(reportCents(data.current.creditCardsEur)))),
                loans: moneyEur(fromMoneyCents(magnitude(reportCents(data.current.loansEur)))),
              })
            }}
          </dd>
        </div>
        <div>
          <dt>{{ t('reporting.netWorthView.periodChange') }}</dt>
          <dd
            class="monet-number"
            :class="{
              positive: periodDelta !== null && periodDelta > 0n,
              deficit: periodDelta !== null && periodDelta < 0n,
            }"
          >
            {{ periodDelta === null ? t('common.none') : signedEur(periodDelta) }}
          </dd>
          <dd class="monet-muted nw-sub">
            {{ formatMonth(data.period.from) }} – {{ formatMonth(data.period.to) }}
          </dd>
        </div>
      </dl>

      <section class="nw-section">
        <div class="nw-section__head">
          <h2>{{ t('reporting.netWorthView.trend') }}</h2>
          <div class="nw-legend">
            <span><i class="nw-dot nw-dot--net" aria-hidden="true" />{{ t('reporting.netWorth') }}</span>
            <span><i class="nw-dot nw-dot--assets" aria-hidden="true" />{{ t('reporting.netWorthView.assets') }}</span>
            <span><i class="nw-dot nw-dot--liabilities" aria-hidden="true" />{{ t('reporting.netWorthView.liabilities') }}</span>
          </div>
        </div>

        <Plot
          v-if="data.series.length"
          :options="chartOptions"
          :height="220"
          @select="(index) => { selectedIndex = index }"
        />

        <div v-if="selectedPoint" class="nw-selection" role="status">
          <strong>{{ formatMonth(selectedPoint.month) }}</strong>
          <span>{{ t('reporting.netWorth') }}: <strong class="monet-number">{{ moneyEur(selectedPoint.netWorthEur) }}</strong></span>
          <span>{{ t('reporting.netWorthView.assets') }}: <strong class="monet-number">{{ moneyEur(selectedPoint.assetsEur) }}</strong></span>
          <span>{{ t('reporting.netWorthView.liabilities') }}: <strong class="monet-number">{{ moneyEur(selectedPoint.liabilitiesEur) }}</strong></span>
        </div>

        <div class="nw-months" role="list">
          <button
            v-for="(point, index) in data.series"
            :key="point.month"
            type="button"
            class="nw-month-chip"
            :aria-pressed="selectedPoint?.month === point.month"
            @click="selectedIndex = index"
          >
            <span>{{ formatMonth(point.month) }}</span>
            <strong class="monet-number">{{ moneyEur(point.netWorthEur) }}</strong>
          </button>
        </div>
      </section>

      <section class="nw-section">
        <h2>{{ t('reporting.netWorthView.breakdown') }}</h2>
        <p v-if="!groups.length" class="monet-muted">{{ t('reporting.netWorthView.empty') }}</p>
        <div v-else class="nw-groups">
          <article v-for="group in groups" :key="group.key" class="nw-group">
            <header class="nw-group__head">
              <h3>{{ group.title }}</h3>
              <strong class="monet-number">{{ moneyEur(group.total) }}</strong>
            </header>
            <ul class="nw-accounts" role="list">
              <li v-for="account in group.accounts" :key="account.id" class="nw-account">
                <div class="nw-account__main">
                  <span class="nw-account__name">
                    {{ account.name }}
                    <span v-if="account.archived" class="monet-muted">({{ t('accounts.archived') }})</span>
                  </span>
                  <span class="monet-muted nw-account__meta">
                    {{ t(`accounts.types.${account.type}`) }}
                    <template v-if="account.type === 'INVESTMENT' && account.investedAmount !== null && account.unrealizedGain !== null">
                      · {{ t('accounts.investment.invested', { amount: formatMoney(account.investedAmount, account.currency, locale) }) }}
                      ·
                      <span :class="`nw-gain--${investmentGainSign(account.unrealizedGain)}`">
                        {{
                          t('accounts.investment.unrealizedGain', {
                            amount: (reportCents(account.unrealizedGain) > 0n ? '+' : '') + formatMoney(account.unrealizedGain, account.currency, locale),
                          })
                        }}
                      </span>
                    </template>
                    <template v-else-if="account.type === 'LOAN'">
                      <template v-if="account.loan?.lenderName"> · {{ account.loan.lenderName }}</template>
                      <template v-if="loanPayoffPct(account) !== null">
                        · {{ t('accounts.loan.paidProgress', { pct: loanPayoffPct(account) }) }}
                      </template>
                    </template>
                  </span>
                </div>
                <div class="nw-account__amounts">
                  <strong class="monet-number">{{ moneyEur(account.balanceEur) }}</strong>
                  <span v-if="account.currency !== 'EUR'" class="monet-muted monet-number nw-account__native">
                    {{ formatMoney(account.balance, account.currency, locale) }}
                  </span>
                </div>
              </li>
            </ul>
          </article>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
.net-worth { display: grid; gap: 1.15rem; min-width: 0; }
.net-worth :is(h2, h3, p, dl, dd, ul) { margin: 0; }
.nw-controls { display: flex; flex-wrap: wrap; align-items: end; gap: .65rem; }
.nw-controls > :deep(.monet-control) { flex: 0 1 14rem; min-width: 11rem; }

.nw-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-block: 1px solid var(--monet-divider); }
.nw-kpis > div { display: grid; gap: .25rem; align-content: start; padding: .8rem; min-width: 0; }
.nw-kpis > div + div { border-inline-start: 1px solid var(--monet-divider); }
.nw-kpis dt { color: var(--monet-muted); font-size: .82rem; letter-spacing: .05em; text-transform: uppercase; }
.nw-kpis dd:first-of-type { font-size: clamp(1rem, 2.2vw, 1.75rem); font-weight: 700; letter-spacing: -.02em; }
.nw-sub { font-size: .8rem; }
.deficit, .nw-gain--negative { color: var(--monet-error); }
.positive, .nw-gain--positive { color: var(--monet-success); }

.nw-section { display: grid; gap: .75rem; min-width: 0; }
.nw-section__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; }
.nw-legend { display: flex; flex-wrap: wrap; gap: 1rem; font-size: .85rem; }
.nw-legend > span { display: inline-flex; align-items: center; gap: .4rem; }
.nw-dot { inline-size: .65rem; block-size: .65rem; border-radius: 2px; display: inline-block; }
.nw-dot--net { background: #ff750c; }
.nw-dot--assets { background: #2e7d5b; }
.nw-dot--liabilities { background: #b6635c; }

.nw-selection { display: flex; flex-wrap: wrap; gap: .35rem 1.1rem; padding: .55rem .75rem; border-inline-start: 3px solid var(--monet-signal); background: var(--monet-surface); font-size: .9rem; }
.nw-months { display: flex; flex-wrap: wrap; gap: .35rem; }
.nw-month-chip { display: inline-flex; align-items: center; gap: .45rem; padding: .28rem .55rem; border: 1px solid var(--monet-divider); background: transparent; color: inherit; font: inherit; font-size: .82rem; cursor: pointer; }
.nw-month-chip:hover, .nw-month-chip[aria-pressed='true'] { background: var(--monet-selection); border-color: var(--monet-accent); }

.nw-groups { display: grid; gap: .9rem; }
.nw-group { border: 1px solid var(--monet-divider); background: var(--monet-surface); }
.nw-group__head { display: flex; justify-content: space-between; align-items: baseline; gap: .5rem; padding: .6rem .85rem; border-block-end: 1px solid var(--monet-divider); }
.nw-group__head h3 { font-size: .95rem; }
.nw-accounts { list-style: none; padding: 0; }
.nw-account { display: flex; justify-content: space-between; align-items: center; gap: .75rem; padding: .55rem .85rem; }
.nw-account + .nw-account { border-block-start: 1px solid var(--monet-divider); }
.nw-account__main { display: grid; gap: .15rem; min-width: 0; }
.nw-account__name { font-weight: 500; overflow-wrap: anywhere; }
.nw-account__meta { font-size: .82rem; }
.nw-account__amounts { display: grid; justify-items: end; flex-shrink: 0; }
.nw-account__native { font-size: .8rem; }

@media (max-width: 900px) {
  .nw-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .nw-kpis > div:nth-child(3) { border-inline-start: 0; border-block-start: 1px solid var(--monet-divider); }
  .nw-kpis > div:nth-child(4) { border-block-start: 1px solid var(--monet-divider); }
}
@media (max-width: 560px) {
  .nw-kpis { grid-template-columns: minmax(0, 1fr); }
  .nw-kpis > div + div { border-inline-start: 0; border-block-start: 1px solid var(--monet-divider); }
}
</style>
