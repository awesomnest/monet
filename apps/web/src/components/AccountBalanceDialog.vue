<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, ApiError } from '@/api/client'
import type { Account } from '@/api/types'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { formatMoney, todayIso, toApiSignedAmount } from '@/utils/money'
import { errorText } from '@/utils/errors'

type Comparison = { date: string; ledgerBalance: string; bankBalance: string; difference: string }
type Adjustment = { id: string; kind?: 'RECONCILIATION' | 'VALUATION'; date: string; amount: string; bankBalance: string; ledgerBalance: string }
const props = defineProps<{ account: Account }>()
const emit = defineEmits<{ closed: []; updated: [] }>()
const { t, locale } = useI18n()
const isInvestment = computed(() => props.account.type === 'INVESTMENT')
const date = ref(todayIso())
const bankBalance = ref('')
const comparison = ref<Comparison | null>(null)
const history = ref<Adjustment[]>([])
const notice = ref('')
const error = ref('')
const busy = ref(false)
const canCompare = computed(() => date.value >= props.account.openingDate && toApiSignedAmount(bankBalance.value ?? '') !== null)
const money = (amount: string) => formatMoney(amount, props.account.currency, locale.value)
const endpoint = `/accounts/${props.account.id}`

async function loadHistory(): Promise<void> {
  try {
    history.value = await api<Adjustment[]>('GET', `${endpoint}/adjustments`)
  } catch (e) {
    error.value = errorText(e, t)
  }
}

async function compare(): Promise<void> {
  const query = new URLSearchParams({ date: date.value, bankBalance: toApiSignedAmount(bankBalance.value) ?? '' })
  comparison.value = await api<Comparison>('GET', `${endpoint}/balance-preview?${query}`)
}

async function submit(): Promise<void> {
  if (busy.value || !canCompare.value || props.account.access !== 'WRITE') return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    if (!comparison.value) {
      await compare()
      return
    }
    const result = await api<Comparison & { id: string | null }>('POST', `${endpoint}/reconcile`, {
      date: date.value,
      bankBalance: comparison.value.bankBalance,
      expectedBalance: comparison.value.ledgerBalance,
      kind: isInvestment.value ? 'VALUATION' : 'RECONCILIATION',
    })
    comparison.value = null
    notice.value = t(result.id ? (isInvestment.value ? 'balance.valuationSaved' : 'balance.adjusted') : 'balance.alreadyReconciled')
    if (result.id) {
      emit('updated')
      await loadHistory()
    }
  } catch (e) {
    error.value = errorText(e, t)
    if (e instanceof ApiError && e.code === 'BALANCE_PREVIEW_CHANGED') {
      comparison.value = null
      try { await compare() } catch (next) { error.value = errorText(next, t) }
    }
  } finally {
    busy.value = false
  }
}

watch([date, bankBalance], () => { comparison.value = null; notice.value = '' })
onMounted(loadHistory)
</script>

<template>
  <UiDialog :model-value="true" :title="account.name" placement="editor" :busy="busy" @update:model-value="emit('closed')">
    <form class="monet-form" @submit.prevent="submit">
      <template v-if="account.access === 'WRITE'">
        <div class="monet-form__grid">
          <UiInput v-model="date" type="date" :min="account.openingDate" :disabled="busy"
            :label="t(isInvestment ? 'balance.valuationDate' : 'balance.date')" />
          <UiInput v-model="bankBalance" inputmode="decimal" :disabled="busy"
            :label="`${t(isInvestment ? 'balance.marketValue' : 'balance.bankBalance')} (${account.currency})`" />
        </div>
        <dl v-if="comparison" class="balance-comparison monet-number">
          <dt>{{ t('balance.ledgerBalance') }}</dt><dd>{{ money(comparison.ledgerBalance) }}</dd>
          <dt>{{ t(isInvestment ? 'balance.marketValue' : 'balance.bankBalance') }}</dt><dd>{{ money(comparison.bankBalance) }}</dd>
          <dt>{{ t(isInvestment ? 'balance.valuationChange' : 'balance.adjustment') }}</dt><dd>{{ money(comparison.difference) }}</dd>
        </dl>
      </template>
      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
      <p v-if="notice" class="monet-notice monet-notice--success" role="status">{{ notice }}</p>
      <section v-if="history.length || account.access !== 'WRITE'" class="monet-stack">
        <h3>{{ t(isInvestment ? 'balance.valuationHistory' : 'balance.history') }}</h3>
        <ul v-if="history.length" class="balance-history monet-number" role="list">
          <li v-for="row in history" :key="row.id">
            <strong>
              {{ row.date }} · {{ money(row.amount) }}
              <span v-if="row.kind" class="monet-muted"> · {{ t(`balance.kind.${row.kind}`) }}</span>
            </strong>
            <small class="monet-muted">{{ t('balance.ledgerBalance') }} {{ money(row.ledgerBalance) }} → {{ money(row.bankBalance) }}</small>
          </li>
        </ul>
        <p v-else>{{ t('common.empty') }}</p>
      </section>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="busy" @click="emit('closed')">{{ t('common.close') }}</button>
        <button v-if="account.access === 'WRITE'" type="submit" class="monet-button monet-button--primary" :aria-busy="busy"
          :disabled="busy || !canCompare || Boolean(notice)">
          {{ t(comparison ? (isInvestment ? 'balance.confirmValuation' : 'balance.confirm') : 'balance.compare') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>

<style scoped>
.balance-comparison { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); gap: 0.5rem 1rem; border: 1px solid var(--monet-divider); padding: 0.75rem; }
.balance-comparison dd { margin: 0; font-weight: 650; text-align: end; }
.balance-history li { display: grid; gap: 0.25rem; border-block-start: 1px solid var(--monet-divider); padding: 0.625rem 0; }
</style>
