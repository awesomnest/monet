<script setup lang="ts">
import { RefreshCw, Sparkles, Store } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { ShoppingOptimizationResult } from '@/api/shopping'
import { formatMoney } from '@/utils/money'

defineProps<{
  result: ShoppingOptimizationResult | null
  loading: boolean
  error: string
}>()

const emit = defineEmits<{ refresh: [] }>()
const { t, locale } = useI18n()
const eur = (v: string) => formatMoney(v, 'EUR', locale.value)
</script>

<template>
  <section class="monet-panel monet-stack" :aria-label="t('shopping.optimizerTitle')">
    <header class="monet-toolbar">
      <h2 class="optimizer-heading">
        <Store :size="18" aria-hidden="true" />
        {{ t('shopping.optimizerTitle') }}
      </h2>
      <button
        type="button"
        class="monet-button monet-button--quiet"
        :disabled="loading"
        :aria-busy="loading"
        @click="emit('refresh')"
      >
        <RefreshCw :size="16" aria-hidden="true" />
        {{ t('shopping.refreshPrices') }}
      </button>
    </header>

    <div v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</div>
    <progress v-else-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>
    <p v-else-if="!result || !result.singleShopRanking.length" class="monet-muted">
      {{ t('shopping.optimizerEmpty') }}
    </p>
    <template v-else>
      <p class="monet-muted">
        {{ t('shopping.optimizerCoverageSummary', { priced: result.pricedItemCount, total: result.totalItemCount, days: result.lookbackDays }) }}
      </p>

      <div v-if="result.bestSplitPlan" class="monet-notice monet-notice--success split-banner">
        <Sparkles :size="16" aria-hidden="true" />
        <div>
          <strong>{{ t('shopping.splitTitle', { total: eur(result.bestSplitPlan.estimatedTotalEur), savings: eur(result.bestSplitPlan.savingsVsBestSingleEur) }) }}</strong>
          <p class="monet-muted">
            {{
              result.bestSplitPlan.shops
                .map((s) => `${s.merchantName}: ${eur(s.subtotalEur)} (${s.itemIds.length})`)
                .join(' · ')
            }}
          </p>
        </div>
      </div>

      <div class="monet-table-scroll" role="region" tabindex="0" :aria-label="t('shopping.optimizerTitle')">
        <table class="monet-table">
          <thead>
            <tr>
              <th scope="col">{{ t('shopping.shop') }}</th>
              <th scope="col" class="monet-align-end">{{ t('shopping.covered') }}</th>
              <th scope="col" class="monet-align-end">{{ t('shopping.estimatedTotal') }}</th>
              <th scope="col" class="monet-align-end">{{ t('shopping.vsBest') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(shop, idx) in result.singleShopRanking" :key="shop.merchantId">
              <td>
                <strong>{{ shop.merchantName }}</strong>
                <span v-if="idx === 0" class="monet-status optimizer-badge">{{ t('shopping.cheapest') }}</span>
                <span v-if="shop.promoCount > 0" class="monet-status optimizer-badge">
                  {{ t('shopping.promoBadge', { count: shop.promoCount }) }}
                </span>
              </td>
              <td class="monet-align-end monet-number">{{ shop.coveredCount }} / {{ shop.totalPricedCount }}</td>
              <td class="monet-align-end monet-number"><strong>{{ eur(shop.estimatedTotalEur) }}</strong></td>
              <td class="monet-align-end monet-number">
                {{ shop.deltaVsCheapestEur === '0.00' ? '—' : `+${eur(shop.deltaVsCheapestEur)}` }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <details v-if="result.itemBestPrices.length" class="optimizer-details">
        <summary>{{ t('shopping.perItemPrices') }}</summary>
        <ul class="monet-list" role="list">
          <li v-for="entry in result.itemBestPrices" :key="entry.itemId" class="monet-toolbar">
            <div>
              <strong>{{ entry.label }}</strong>
              <span v-if="entry.bestOffer" class="monet-muted">
                · {{ entry.bestOffer.merchantName }}
                <template v-if="entry.bestOffer.source === 'LEAFLET'">
                  ({{ entry.bestOffer.loyaltyProgram ? `${t('shopping.sourceLeaflet')} · ${entry.bestOffer.loyaltyProgram}` : t('shopping.sourceLeaflet') }})
                </template>
              </span>
            </div>
            <strong v-if="entry.bestOffer" class="monet-number">{{ eur(entry.bestOffer.estimatedLineTotal) }}</strong>
          </li>
        </ul>
      </details>
    </template>
  </section>
</template>

<style scoped>
.optimizer-heading { display: inline-flex; align-items: center; gap: 0.4rem; margin: 0; font-size: 1rem; }
.optimizer-badge { margin-inline-start: 0.4rem; }
.split-banner { display: flex; align-items: flex-start; gap: 0.5rem; }
.optimizer-details summary { cursor: pointer; font-weight: 600; }
</style>
