<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Currency, Transaction } from '@/api/types'
import { formatMoney } from '@/utils/money'

const props = defineProps<{ entry: Transaction; accountCurrency?: Currency; destinationCurrency?: Currency }>()
const { t, locale } = useI18n()
const money = (amount: string, currency: Currency) => formatMoney(amount, currency, locale.value)
const sign = computed(() => {
  const { type, redacted, direction } = props.entry
  if (redacted) return direction === 'IN' ? '+' : '−'
  return type === 'INCOME' ? '+' : type === 'EXPENSE' ? '−' : ''
})
const received = computed(() => {
  const { entry, destinationCurrency } = props
  if (entry.redacted || !entry.toAmount || !destinationCurrency) return null
  if (destinationCurrency === entry.currency && entry.toAmount === entry.amount) return null
  return money(entry.toAmount, destinationCurrency)
})
</script>

<template>
  <div class="ledger-amount monet-number">
    <strong :class="{ 'ledger-amount--deleted': entry.deleted }">{{ sign }}{{ money(entry.amount, entry.currency) }}</strong>
    <small v-if="!entry.redacted && accountCurrency && entry.currency !== accountCurrency">{{ money(entry.accountAmount, accountCurrency) }}</small>
    <small v-if="received">{{ t('transactions.receivedSummary', { amount: received }) }}</small>
    <small v-if="!entry.redacted && entry.estimatedRate">{{ t('transactions.estimatedRate', { date: entry.exchangeRateDate }) }}</small>
  </div>
</template>

<style scoped>
.ledger-amount { display: grid; gap: 0.125rem; }
.ledger-amount small { color: var(--monet-muted); }
.ledger-amount--deleted { text-decoration: line-through; }
</style>
