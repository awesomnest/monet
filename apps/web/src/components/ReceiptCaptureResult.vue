<script setup lang="ts">
import ReceiptStatus from '@/components/ReceiptStatus.vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { Account, PersonName, Receipt } from '@/api/types'
import ReceiptPayment from '@/components/ReceiptPayment.vue'
import ReceiptClassificationPanel from '@/components/ReceiptClassificationPanel.vue'
import { inboxChanged } from '@/utils/inboxUpdates'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'

const props = defineProps<{ receiptId: string; accounts: Account[]; persons: PersonName[] }>()
const emit = defineEmits<{ scanNext: [] }>()
const { t, locale } = useI18n()
const receipt = ref<Receipt | null>(null)
const error = ref('')
const active = ref<string | null>(null)
const retrying = ref(false)
const reviewLink = computed(() => ({
  name: 'inbox', query: { receipt: props.receiptId, type: receipt.value?.status === 'DUPLICATE' ? 'POSSIBLE_DUPLICATE' : 'RECEIPT_TOTAL_MISMATCH' },
}))
const unknown = computed(() => receipt.value?.items?.filter((line) => line.classificationOpen) ?? [])
const recognized = computed(() => receipt.value?.items?.filter((line) => line.kind === 'ITEM' && line.productId).length ?? 0)

async function load(): Promise<void> {
  error.value = ''
  const id = props.receiptId
  try {
    const result = await api<Receipt>('GET', `/receipts/${id}`)
    if (id === props.receiptId) receipt.value = result
  } catch (e) {
    if (id === props.receiptId) error.value = errorText(e, t)
  }
}

async function saved(): Promise<void> {
  active.value = null
  await load()
  active.value = unknown.value[0]?.id ?? null
}

async function retry(): Promise<void> {
  if (retrying.value) return
  retrying.value = true
  error.value = ''
  try {
    await api('POST', `/receipts/${props.receiptId}/reprocess`)
    inboxChanged()
    await load()
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    retrying.value = false
  }
}

watch(() => props.receiptId, load, { immediate: true })
</script>

<template>
  <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
  <article v-if="receipt" class="monet-panel monet-stack">
    <header class="monet-toolbar capture-result-heading">
      <div v-if="!['DUPLICATE', 'FAILED'].includes(receipt.status) && (receipt.merchantName || receipt.totalAmount)">
        <h3 v-if="receipt.merchantName">{{ receipt.merchantName }}</h3>
        <p class="monet-muted monet-number">
          {{ [receipt.occurredOn, receipt.totalAmount && formatMoney(receipt.totalAmount, receipt.currency ?? 'EUR', locale)].filter(Boolean).join(' · ') }}
        </p>
      </div>
      <ReceiptStatus :status="receipt.status" />
    </header>
    <RouterLink v-if="receipt.status === 'DUPLICATE'" class="monet-button" :to="reviewLink">{{ t('capture.reviewDuplicate') }}</RouterLink>
    <template v-else-if="receipt.status === 'FAILED'">
      <p v-if="receipt.failureReason">{{ t('receipts.failure.' + receipt.failureReason) }}</p>
      <div class="monet-actions">
        <button type="button" class="monet-button monet-button--primary" :disabled="retrying" :aria-busy="retrying" @click="retry">
          {{ t('capture.retryLookup') }}
        </button>
        <RouterLink class="monet-button" :to="{ name: 'transactions', query: { new: '1' } }">{{ t('capture.transaction') }}</RouterLink>
      </div>
    </template>
    <template v-else>
      <ReceiptPayment :receipt="receipt" :accounts="accounts" :persons="persons" @updated="load" @stale="load" />
      <div v-if="receipt.reviewReasons.includes('TOTAL_MISMATCH')" class="monet-notice monet-notice--warning">
        <RouterLink class="monet-button" :to="reviewLink">{{ t('capture.reviewTotal') }}</RouterLink>
      </div>
      <p v-if="recognized">{{ t('classification.recognized', recognized) }}</p>
      <ul v-if="unknown.length" class="monet-list monet-action-list" role="list">
        <li v-for="line in unknown" :key="line.id">
          <button type="button" class="monet-button monet-button--quiet" @click="active = line.id">{{ line.rawName }}</button>
        </li>
      </ul>
      <footer class="monet-actions">
        <RouterLink class="monet-button" :to="{ name: 'receipt', params: { id: receipt.id } }">{{ t('inbox.viewReceipt') }}</RouterLink>
        <button type="button" class="monet-button monet-button--primary" @click="emit('scanNext')">{{ t('capture.scanNext') }}</button>
      </footer>
    </template>
  </article>
  <ReceiptClassificationPanel v-if="active" :key="active" :item-id="active" :remaining="unknown.length"
    @skipped="active = null" @saved="saved" />
</template>

<style scoped>
.capture-result-heading { margin: 0; }
.capture-result-heading h3 { font-size: 1.125rem; }
</style>
