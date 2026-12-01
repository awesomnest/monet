<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { Receipt, ReceiptItem } from '@/api/types'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { errorText } from '@/utils/errors'
import { formatMoney, toApiSignedAmount } from '@/utils/money'

const props = defineProps<{
  receipt: Receipt
  discountItem: ReceiptItem | null
}>()

const emit = defineEmits<{
  close: []
  saved: [receipt: Receipt]
}>()

const { t, locale } = useI18n()
const busy = ref(false)
const error = ref('')
const amounts = ref<Record<string, string>>({})
const selectedForSplit = ref<Record<string, boolean>>({})

const currency = computed(() => props.receipt.currency || 'EUR')
const money = (value: string): string => formatMoney(value, currency.value, locale.value)

const targetItems = computed(() =>
  (props.receipt.items ?? []).filter((item) => item.kind === 'ITEM'),
)

function parseCents(raw: string | undefined): bigint | null {
  if (!raw || !raw.trim()) return 0n
  const apiAmt = toApiSignedAmount(raw)
  if (apiAmt === null || apiAmt.startsWith('-')) return null
  const [whole = '0', frac = ''] = apiAmt.split('.')
  if (frac.length > 2) return null
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'))
}

function centsToMoney(cents: bigint): string {
  const neg = cents < 0n
  const abs = neg ? -cents : cents
  const whole = abs / 100n
  const frac = String(abs % 100n).padStart(2, '0')
  return `${neg ? '-' : ''}${whole}.${frac}`
}

const discountTotalCents = computed<bigint>(() => {
  if (!props.discountItem) return 0n
  const raw = props.discountItem.reviewedTotalPrice ?? props.discountItem.totalPrice
  const normalized = raw.startsWith('-') ? raw.slice(1) : raw
  return parseCents(normalized) ?? 0n
})

const allocatedSumCents = computed<bigint | null>(() => {
  let sum = 0n
  for (const item of targetItems.value) {
    const parsed = parseCents(amounts.value[item.id])
    if (parsed === null) return null
    sum += parsed
  }
  return sum
})

const remainingCents = computed<bigint | null>(() => {
  if (allocatedSumCents.value === null) return null
  return discountTotalCents.value - allocatedSumCents.value
})

const hasExistingAllocations = computed(
  () => (props.discountItem?.discountAllocations?.length ?? 0) > 0,
)

watch(
  () => props.discountItem,
  (item) => {
    error.value = ''
    if (!item) return
    const nextAmounts: Record<string, string> = {}
    const nextSelected: Record<string, boolean> = {}
    const byTarget = new Map((item.discountAllocations ?? []).map((a) => [a.targetItemId, a.amount]))
    for (const target of targetItems.value) {
      nextAmounts[target.id] = byTarget.get(target.id) ?? ''
      nextSelected[target.id] = byTarget.size > 0 ? byTarget.has(target.id) : true
    }
    amounts.value = nextAmounts
    selectedForSplit.value = nextSelected
  },
  { immediate: true },
)

async function saveManual(): Promise<void> {
  const discount = props.discountItem
  if (!discount || busy.value) return
  error.value = ''

  const allocations: { targetItemId: string; amount: string }[] = []
  for (const target of targetItems.value) {
    const raw = amounts.value[target.id]?.trim() ?? ''
    if (!raw) continue
    const cents = parseCents(raw)
    if (cents === null || cents <= 0n) {
      error.value = t('receipts.detail.discountInvalidAmount')
      return
    }
    allocations.push({ targetItemId: target.id, amount: centsToMoney(cents) })
  }

  if (remainingCents.value === null || remainingCents.value < 0n) {
    error.value = t('receipts.detail.discountOverAllocated')
    return
  }

  busy.value = true
  try {
    const updated = await api<Receipt>(
      'PUT',
      `/receipts/${props.receipt.id}/discounts/${discount.id}/allocations`,
      { allocations },
    )
    emit('saved', updated)
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    busy.value = false
  }
}

async function splitProportionally(): Promise<void> {
  const discount = props.discountItem
  if (!discount || busy.value) return
  error.value = ''
  const chosenIds = targetItems.value
    .filter((item) => selectedForSplit.value[item.id])
    .map((item) => item.id)
  if (!chosenIds.length) {
    error.value = t('receipts.detail.discountSelectOne')
    return
  }
  busy.value = true
  try {
    const updated = await api<Receipt>(
      'POST',
      `/receipts/${props.receipt.id}/discounts/${discount.id}/allocate-proportional`,
      { targetItemIds: chosenIds },
    )
    emit('saved', updated)
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    busy.value = false
  }
}

async function clearAllocations(): Promise<void> {
  const discount = props.discountItem
  if (!discount || busy.value) return
  error.value = ''
  busy.value = true
  try {
    const updated = await api<Receipt>(
      'DELETE',
      `/receipts/${props.receipt.id}/discounts/${discount.id}/allocations`,
    )
    emit('saved', updated)
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiDialog
    :model-value="discountItem !== null"
    :title="discountItem ? `${t('receipts.detail.allocateDiscount')}: ${discountItem.rawName}` : ''"
    :busy="busy"
    placement="editor"
    @update:model-value="!$event && emit('close')"
  >
    <form v-if="discountItem" class="monet-form" @submit.prevent="saveManual">
      <div class="monet-panel discount-summary">
        <div>
          <span class="monet-muted">{{ t('receipts.detail.discountTotal') }}</span>
          <strong class="monet-number">{{ money(centsToMoney(discountTotalCents)) }}</strong>
        </div>
        <div>
          <span class="monet-muted">{{ t('receipts.detail.discountRemaining') }}</span>
          <strong
            class="monet-number"
            :class="{ 'discount-summary--over': remainingCents !== null && remainingCents < 0n }"
          >
            {{ remainingCents === null ? '—' : money(centsToMoney(remainingCents)) }}
          </strong>
        </div>
      </div>

      <p class="monet-muted">{{ t('receipts.detail.discountHint') }}</p>

      <div class="monet-actions">
        <button
          type="button"
          class="monet-button"
          :disabled="busy"
          :aria-busy="busy"
          @click="splitProportionally"
        >
          {{ t('receipts.detail.splitProportionally') }}
        </button>
        <button
          v-if="hasExistingAllocations"
          type="button"
          class="monet-button monet-button--quiet"
          :disabled="busy"
          @click="clearAllocations"
        >
          {{ t('receipts.detail.clearDiscount') }}
        </button>
      </div>

      <ul class="monet-list discount-items" role="list">
        <li v-for="item in targetItems" :key="item.id" class="discount-item-row">
          <label class="discount-item-check">
            <input v-model="selectedForSplit[item.id]" type="checkbox" :disabled="busy" />
            <span class="discount-item-meta">
              <strong>{{ item.productName ?? item.rawName }}</strong>
              <span class="monet-muted monet-number">{{ money(item.reviewedTotalPrice ?? item.totalPrice) }}</span>
            </span>
          </label>
          <UiInput
            :model-value="amounts[item.id] ?? ''"
            :label="t('receipts.detail.discountForItem')"
            inputmode="decimal"
            placeholder="0.00"
            :disabled="busy"
            @update:model-value="amounts[item.id] = $event"
          />
        </li>
      </ul>

      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="busy" @click="emit('close')">
          {{ t('common.cancel') }}
        </button>
        <button
          type="submit"
          class="monet-button monet-button--primary"
          :disabled="busy || remainingCents === null || remainingCents < 0n"
          :aria-busy="busy"
        >
          {{ t('common.save') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>

<style scoped>
.discount-summary {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
}
.discount-summary > div {
  display: grid;
  gap: 0.25rem;
}
.discount-summary--over {
  color: var(--monet-danger);
}
.discount-items {
  max-height: 22rem;
  overflow-y: auto;
}
.discount-item-row {
  display: grid;
  grid-template-columns: 1fr 7.5rem;
  align-items: center;
  gap: 0.75rem;
}
.discount-item-check {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  cursor: pointer;
}
.discount-item-meta {
  display: grid;
  gap: 0.125rem;
}
</style>
