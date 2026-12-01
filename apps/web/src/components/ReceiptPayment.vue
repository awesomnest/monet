<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, ApiError } from '@/api/client'
import { listAccountPaymentInstruments, type PaymentInstrument } from '@/api/paymentInstruments'
import type { Account, PersonName, Receipt } from '@/api/types'
import BalanceImpactSelect from '@/components/BalanceImpactSelect.vue'
import { inboxChanged } from '@/utils/inboxUpdates'
import { errorText } from '@/utils/errors'

const props = defineProps<{ receipt: Receipt; accounts: Account[]; persons: PersonName[] }>()
const emit = defineEmits<{ updated: []; stale: [] }>()
const { t } = useI18n()
const account = computed(() => props.accounts.find((account) => account.id === props.receipt.accountId))
const writable = computed(() => props.accounts.filter((account) => account.access !== 'READ'))
const canCorrect = computed(() => !props.receipt.accountId || Boolean(writable.value.find((account) => account.id === props.receipt.accountId)))
const beneficiaries = computed(() => props.persons.map(({ id, name }) => ({ title: name, value: id })))
const title = computed(() => t(props.receipt.transactionId ? 'capture.correctPayment' : 'capture.assignPayment'))
const staleCanReload = computed(() => stale.value && updatedAt !== props.receipt.updatedAt)
const open = ref(false)
const busy = ref(false)
const error = ref('')
const stale = ref(false)
const affectsBalance = ref(true)
const accountId = ref<string | null>(null)
const paymentInstrumentId = ref<string | null>(null)
const payerPersonId = ref<string | null>(null)
const beneficiaryId = ref<string | null>(null)
const cards = ref<PaymentInstrument[]>([])
let updatedAt = ''

const cardChoices = computed(() =>
  cards.value
    .filter((card) => !card.archivedAt || (card.id === props.receipt.paymentInstrumentId && card.accountId === props.receipt.accountId))
    .map((card) => ({
      value: card.id,
      title: card.archivedAt ? `${card.label} · ${t('accounts.archived')}` : card.label,
    })),
)

const payerOptions = computed(() => [
  ...beneficiaries.value,
  ...(props.receipt.payerPersonId && props.receipt.payerName && !props.persons.some(({ id }) => id === props.receipt.payerPersonId)
    ? [{ value: props.receipt.payerPersonId, title: props.receipt.payerName }]
    : []),
])

watch([open, accountId], async ([visible, id], _prev, onCleanup) => {
  cards.value = []
  if (!visible || !id) {
    paymentInstrumentId.value = null
    return
  }
  let active = true
  onCleanup(() => { active = false })
  try {
    const result = await listAccountPaymentInstruments(id)
    if (!active) return
    cards.value = result.items
    if (paymentInstrumentId.value && !cardChoices.value.some(({ value }) => value === paymentInstrumentId.value)) {
      paymentInstrumentId.value = null
    }
  } catch {
    if (active) cards.value = []
  }
})

function onAccountChange(nextId: string | null): void {
  if (nextId !== accountId.value) paymentInstrumentId.value = null
  accountId.value = nextId
  affectsBalance.value = props.receipt.affectsBalance ?? writable.value.find((value) => value.id === nextId)?.defaultAffectsBalance ?? true
}

function onCardChange(nextCardId: string | null): void {
  paymentInstrumentId.value = nextCardId
  const card = cards.value.find((item) => item.id === nextCardId)
  if (card && card.holderPersonIds.length === 1 && !payerPersonId.value) {
    payerPersonId.value = card.holderPersonIds[0] ?? null
  }
}

function edit(): void {
  accountId.value = account.value?.id ?? null
  paymentInstrumentId.value = props.receipt.paymentInstrumentId ?? null
  payerPersonId.value = props.receipt.payerPersonId ?? null
  beneficiaryId.value = props.receipt.beneficiaryId
  affectsBalance.value = props.receipt.affectsBalance ?? account.value?.defaultAffectsBalance ?? true
  updatedAt = props.receipt.updatedAt
  stale.value = false
  error.value = ''
  open.value = true
}

async function save(): Promise<void> {
  if (!accountId.value || busy.value || stale.value) return
  busy.value = true
  error.value = ''
  try {
    await api('PUT', `/receipts/${props.receipt.id}/payment`, {
      accountId: accountId.value,
      paymentInstrumentId: paymentInstrumentId.value,
      payerPersonId: payerPersonId.value,
      beneficiaryId: beneficiaryId.value,
      updatedAt,
      affectsBalance: affectsBalance.value,
    })
    open.value = false
    inboxChanged()
    emit('updated')
  } catch (e) {
    error.value = errorText(e, t)
    if (e instanceof ApiError && e.code === 'RECEIPT_PAYMENT_CHANGED') {
      stale.value = true
      emit('stale')
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="receipt.totalAmount && ['PROCESSED', 'NEEDS_REVIEW'].includes(receipt.status)" class="monet-stack">
    <p class="monet-notice" :class="receipt.transactionId ? 'monet-notice--success' : 'monet-notice--warning'" role="status">
      {{ receipt.transactionId ? (account ? t('capture.bookedIn', { account: account.name }) : t('capture.booked')) : t('capture.paymentPending') }}
    </p>
    <small v-if="receipt.paymentInstrumentLabel || receipt.payerName" class="monet-muted">
      {{ [
        receipt.paymentInstrumentLabel ? `${t('paymentInstruments.card')}: ${receipt.paymentInstrumentLabel}` : null,
        receipt.payerName ? `${t('paymentInstruments.payer')}: ${receipt.payerName}` : null,
      ].filter(Boolean).join(' · ') }}
    </small>
    <small v-if="receipt.affectsBalance === false" class="monet-muted">{{ t('transactions.recordOnly') }}</small>
    <div v-if="writable.length && canCorrect">
      <button type="button" class="monet-button" @click="edit">{{ title }}</button>
    </div>

    <UiDialog v-model="open" :title="title" placement="editor" :busy="busy">
      <form class="monet-form" @submit.prevent="save">
        <UiPicker :model-value="accountId" :label="t('receipts.upload.account')" :disabled="busy"
          :items="writable.map(({ id, name }) => ({ value: id, title: name }))"
          @update:model-value="onAccountChange" />
        <UiPicker v-if="cardChoices.length" :model-value="paymentInstrumentId" :label="t('paymentInstruments.card')" :disabled="busy"
          :items="cardChoices" :placeholder="t('paymentInstruments.directAccount')" clearable
          @update:model-value="onCardChange" />
        <UiPicker v-model="payerPersonId" :label="t('paymentInstruments.payer')" :disabled="busy"
          :items="payerOptions" :placeholder="t('paymentInstruments.unknownPayer')" clearable />
        <UiPicker v-model="beneficiaryId" :label="t('receipts.upload.beneficiary')" :disabled="busy"
          :items="beneficiaries" :placeholder="t('common.household')" clearable />
        <BalanceImpactSelect v-model="affectsBalance" :disabled="busy" />
        <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
        <footer class="monet-form__footer">
          <button type="button" class="monet-button" :disabled="busy" @click="open = false">{{ t('common.cancel') }}</button>
          <button v-if="stale" type="button" class="monet-button" @click="staleCanReload ? edit() : emit('stale')">{{ t('common.reload') }}</button>
          <button v-else type="submit" class="monet-button monet-button--primary" :disabled="busy || !accountId" :aria-busy="busy">{{ t('common.save') }}</button>
        </footer>
      </form>
    </UiDialog>
  </div>
</template>
