<script setup lang="ts">
import UiPagination from '@/components/ui/UiPagination.vue'
import { ArrowLeft, Bell } from '@lucide/vue'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { PRODUCT_UNITS, type ProductPrice, type ProductPriceHistory } from '@/api/types'
import PriceAlertRuleDialog from '@/components/PriceAlertRuleDialog.vue'
import { productLabel } from '@/utils/catalogue'
import { errorText } from '@/utils/errors'
import UiSelect from '@/components/ui/UiSelect.vue'

const Plot = defineAsyncComponent(() => import('@/components/reporting/ReportPlot.vue'))

const props = defineProps<{ id: string }>()
const { t, locale } = useI18n()
const history = ref<ProductPriceHistory | null>(null)
const loading = ref(false)
const error = ref('')
const alertDialogOpen = ref(false)
const alertSaved = ref(false)
let latestRequest = 0

const shopsByUnit = computed(() =>
  PRODUCT_UNITS.map((unit) => ({
    unit,
    shops: history.value?.comparison.filter((item) => item.normalizedUnit === unit) ?? [],
  })).filter(({ shops }) => shops.length > 0),
)

const language = computed(() => (locale.value === 'sk' ? 'sk-SK' : 'en-GB'))
const priceFormat = computed(
  () =>
    new Intl.NumberFormat(language.value, {
      style: 'currency',
      currency: 'EUR',
      maximumFractionDigits: 4,
    }),
)
const dateFormat = computed(
  () =>
    new Intl.DateTimeFormat(language.value, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }),
)
const date = (value: string) => dateFormat.value.format(new Date(`${value}T00:00:00Z`))
const money = (value: string) => priceFormat.value.format(value as unknown as number)

function normalizedPrice(row: ProductPrice): string {
  if (!row.normalizedUnit || row.normalizedUnitPrice === null) return t('common.none')
  return t('prices.perUnit', {
    price: money(row.normalizedUnitPrice),
    unit: t(`catalogue.units.${row.normalizedUnit}`),
  })
}

const trendUnit = ref<'shelf' | (typeof PRODUCT_UNITS)[number]>('shelf')
const trendChoices = computed(() => [
  { value: 'shelf' as const, title: t('prices.shelf') },
  ...PRODUCT_UNITS.filter((unit) => history.value?.items.some((row) =>
    row.normalizedUnit === unit && row.normalizedUnitPrice !== null,
  )).map((value) => ({ value, title: t('prices.pricesPerUnit', { unit: t(`catalogue.units.${value}`) }) })),
])
watch(trendChoices, (choices) => {
  if (!choices.some(({ value }) => value === trendUnit.value)) trendUnit.value = 'shelf'
})

const points = computed(() => [...(history.value?.items ?? [])]
  .sort((a, b) => a.occurredOn.localeCompare(b.occurredOn))
  .flatMap((row) => {
    const value = trendUnit.value === 'shelf' ? row.shelfUnitPrice
      : row.normalizedUnit === trendUnit.value ? row.normalizedUnitPrice : null
    return value === null ? [] : [{ date: row.occurredOn, label: row.merchant?.name, value }]
  }))
const trend = computed(() => ({
  useUTC: true,
  grid: { top: 16, right: 12, bottom: 28, left: 12 },
  xAxis: {
    type: 'time' as const,
    axisLabel: {
      color: '#868e95',
      formatter: (value: number) => dateFormat.value.format(value),
      hideOverlap: true,
    },
  },
  yAxis: { type: 'value' as const, show: false, scale: true },
  series: [{
    type: 'line' as const,
    // The exact values remain in the adjacent table. Convert only the chart coordinates.
    data: points.value.map((point) => [Date.parse(`${point.date}T00:00:00Z`), Number(point.value)]),
    color: '#d46116', symbolSize: 8,
  }],
}))
const activePoint = ref<number | null>(null)
const selectedPrice = computed(() => activePoint.value === null ? undefined : points.value[activePoint.value])
watch(points, () => { activePoint.value = null })

async function load(page: number): Promise<void> {
  const request = ++latestRequest
  loading.value = true
  error.value = ''
  try {
    const result = await api<ProductPriceHistory>(
      'GET',
      `/products/${props.id}/price-history?page=${page}`,
    )
    if (request !== latestRequest) return
    if (page > Math.max(1, result.totalPages)) {
      await load(Math.max(1, result.totalPages))
      return
    }
    history.value = result
  } catch (cause) {
    if (request === latestRequest) error.value = errorText(cause, t)
  } finally {
    if (request === latestRequest) loading.value = false
  }
}

watch(
  () => props.id,
  () => {
    history.value = null
    void load(1)
  },
  { immediate: true },
)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <RouterLink :to="{ name: 'products' }" class="monet-after monet-button monet-button--quiet price-back">
      <ArrowLeft :size="18" aria-hidden="true" />
      {{ t('nav.products') }}
    </RouterLink>
    <div class="monet-toolbar">
      <h1 class="monet-after">{{ history ? productLabel(history.product) : t('prices.history') }}</h1>
      <button
        v-if="history"
        type="button"
        class="monet-button"
        @click="alertSaved = false; alertDialogOpen = true"
      >
        <Bell :size="16" aria-hidden="true" />{{ t('priceAlerts.setForProduct') }}
      </button>
    </div>
    <p v-if="alertSaved" class="monet-notice" role="status">
      {{ t('priceAlerts.ruleSaved') }}
      <RouterLink :to="{ name: 'reports', query: { comparison: 'priceAlerts' } }" class="monet-link">
        {{ t('reporting.priceAlerts') }}
      </RouterLink>
    </p>
    <PriceAlertRuleDialog
      v-if="history"
      v-model="alertDialogOpen"
      :fixed-product="{ id: history.product.id, name: productLabel(history.product) }"
      @saved="alertSaved = true"
    />
    <progress v-if="loading" class="monet-after monet-progress" :aria-label="t('common.loading')"></progress>
    <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">
      {{ error }}
      <button @click="load(history?.page ?? 1)" type="button" class="monet-button monet-button--quiet">
        {{ t('common.reload') }}
      </button>
    </div>
    <template v-if="history">
      <section aria-labelledby="shop-prices-title" class="monet-after">
        <h2 id="shop-prices-title" class="monet-after">{{ t('prices.compare') }}</h2>
        <p v-if="!shopsByUnit.length">{{ t('prices.noComparable') }}</p>
        <template v-for="{ unit, shops } in shopsByUnit" :key="unit">
          <h3 class="monet-after">{{ t('prices.pricesPerUnit', { unit: t(`catalogue.units.${unit}`) }) }}</h3>
          <div
            class="monet-after monet-table-scroll"
            role="region"
            tabindex="0"
            :aria-label="t('prices.history')"
          >
            <table class="monet-table">
              <thead>
                <tr>
                  <th scope="col">{{ t('catalogue.merchant') }}</th>
                  <th scope="col">{{ t('prices.date') }}</th>
                  <th scope="col">{{ t('catalogue.variant') }}</th>
                  <th scope="col" class="monet-align-end">{{ t('prices.shelf') }}</th>
                  <th scope="col" class="monet-align-end">{{ t('prices.normalized') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in shops" :key="row.id">
                  <td>{{ row.merchant?.name }}</td>
                  <td>{{ date(row.occurredOn) }}</td>
                  <td>{{ row.variant ?? t('common.none') }}</td>
                  <td class="monet-align-end">{{ money(row.shelfUnitPrice) }}</td>
                  <td class="monet-align-end">{{ normalizedPrice(row) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </section>
      <section aria-labelledby="price-history-title" class="monet-stack">
        <h2 id="price-history-title" class="monet-after">{{ t('prices.history') }}</h2>
        <div v-if="history.items.length" class="monet-stack">
          <UiSelect v-model="trendUnit" :label="t('prices.trend')" :items="trendChoices" />
          <Plot :options="trend" :height="180" @select="(index) => (activePoint = index)" />
          <p v-if="selectedPrice" class="monet-notice" role="status">
            {{ date(selectedPrice.date) }} · {{ selectedPrice.label ?? t('common.none') }} ·
            {{
              trendUnit === 'shelf' ? money(selectedPrice.value) : t('prices.perUnit', {
                price: money(selectedPrice.value),
                unit: t(`catalogue.units.${trendUnit}`),
              })
            }}
          </p>
        </div>
        <p v-if="!history.items.length">{{ t('prices.empty') }}</p>
        <div v-else class="monet-table-scroll" role="region" tabindex="0" :aria-label="t('prices.history')">
          <table class="monet-table">
            <thead>
              <tr>
                <th scope="col">{{ t('prices.date') }}</th>
                <th scope="col">{{ t('catalogue.merchant') }}</th>
                <th scope="col">{{ t('catalogue.variant') }}</th>
                <th scope="col" class="monet-align-end">{{ t('prices.shelf') }}</th>
                <th scope="col" class="monet-align-end">{{ t('prices.normalized') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in history.items" :key="row.id">
                <td>
                  <router-link :to="{ name: 'receipt', params: { id: row.receiptId } }">
                    {{ date(row.occurredOn) }}
                  </router-link>
                </td>
                <td>{{ row.merchant?.name ?? t('common.none') }}</td>
                <td>{{ row.variant ?? t('common.none') }}</td>
                <td class="monet-align-end">{{ money(row.shelfUnitPrice) }}</td>
                <td class="monet-align-end">{{ normalizedPrice(row) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <UiPagination
          v-if="history.totalPages > 1"
          :disabled="loading"
          class="monet-before"
          :page="history.page"
          :pages="history.totalPages"
          :label="t('prices.history')"
          @change="load"
        />
      </section>
    </template>
  </section>
</template>

<style scoped>
.price-back { justify-self: start; }
</style>
