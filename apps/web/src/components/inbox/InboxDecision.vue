<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { listPaymentInstruments, type PaymentInstrument } from '@/api/paymentInstruments'
import { isReceiptAccount, type Account, type Category, type InboxDecision, type InboxItem, type PersonName, type Receipt } from '@/api/types'
import { categoryPaths } from '@/utils/categories'
import { errorText } from '@/utils/errors'
import { formatMoney, fromMoneyCents, moneyCents, toApiSignedAmount } from '@/utils/money'
import { toReceiptId } from '@/utils/receipts'

const props = defineProps<{ item: InboxItem; busy: boolean; error: string }>()
const emit = defineEmits<{
  close: []
  resolve: [InboxDecision]
  dismiss: []
  prepare: [InboxDecision]
}>()
const { t, locale } = useI18n()
const type = props.item.type
const loading = ref(false)
const loadError = ref('')
const accountId = ref<string | null>(null)
const paymentInstrumentId = ref<string | null>(null)
const payerPersonId = ref<string | null>(null)
const needsAccount = type === 'ACCOUNT_REQUIRED' || type === 'UNREADABLE_QR'
const keepBeneficiary = ''
const beneficiaryId = ref<string | null>(type === 'ACCOUNT_REQUIRED' ? keepBeneficiary : null)
const persons = ref<PersonName[]>([])
const cards = ref<PaymentInstrument[]>([])
const accountCards = computed(() =>
  cards.value
    .filter((card) => card.accountId === accountId.value && !card.archivedAt)
    .map((card) => ({ title: card.label, value: card.id })),
)
const beneficiaryOptions = computed(() => [
  ...(type === 'ACCOUNT_REQUIRED'
    ? [{ title: t('inbox.keepBeneficiary'), value: keepBeneficiary }]
    : []),
  ...persons.value.map(({ id, name }) => ({ title: name, value: id })),
])
const qrCode = ref('')
const qrPayload = computed(() => toReceiptId(qrCode.value ?? ''))
const categoryId = ref<string | null>(null)
const accounts = ref<Account[]>([])
const categories = ref<Category[]>([])
const categoryOptions = computed(() =>
  categoryPaths(categories.value, locale.value).filter(({ deleted }) => !deleted),
)
const receipt = ref<Receipt | null>(null)
const editTotals = ref(false)
const lineTotals = ref<Record<string, string>>({})
const duplicateDecision = ref<'CONFIRM' | 'KEEP_BOTH'>('CONFIRM')
const dismissKey = computed(
  () =>
    ({
      UNKNOWN_CATEGORY: 'leaveUncategorized',
      FAILED_IMPORT: 'giveUp',
      POSSIBLE_DUPLICATE: 'confirmDuplicate',
      PRICE_WARNING: 'acknowledge',
      RECEIPT_TOTAL_MISMATCH: 'acceptTotal',
      ACCOUNT_REQUIRED: 'chooseAccount',
      UNREADABLE_QR: 'dismiss',
    } as Partial<Record<InboxItem['type'], string>>)[type],
)
const resolveKey = computed(() => {
  if (type === 'POSSIBLE_DUPLICATE')
    return duplicateDecision.value === 'KEEP_BOTH' ? 'keepSeparate' : 'confirmDuplicate'
  if (type === 'RECEIPT_TOTAL_MISMATCH') return editTotals.value ? 'saveCorrections' : 'acceptTotal'
  const actions: Partial<Record<InboxItem['type'], string>> = {
    UNKNOWN_CATEGORY: 'setCategory',
    FAILED_IMPORT: 'retry',
    PRICE_WARNING: 'acknowledge',
    ACCOUNT_REQUIRED: 'assignAccount',
    UNREADABLE_QR: 'importCode',
  }
  return actions[type] ?? 'review'
})

const reconciled = computed(() => {
  const lines = receipt.value?.items
  const total = moneyCents(receipt.value?.totalAmount ?? props.item.context.totalAmount ?? '')
  if (!lines || total === null) return null
  let sum = 0n
  for (const line of lines) {
    const amount = moneyCents(editTotals.value ? lineTotals.value[line.id] ?? '' : line.reviewedTotalPrice ?? line.totalPrice)
    if (amount === null) return null
    sum += amount
  }
  return { sum, difference: total - sum }
})
const decision = computed<InboxDecision | null>(() => {
  if (needsAccount) {
    if (!accountId.value || (type === 'UNREADABLE_QR' && !qrPayload.value)) return null
    return {
      accountId: accountId.value,
      ...(paymentInstrumentId.value ? { paymentInstrumentId: paymentInstrumentId.value } : {}),
      ...(payerPersonId.value ? { payerPersonId: payerPersonId.value } : {}),
      ...(type === 'UNREADABLE_QR' ? { qrPayload: qrPayload.value ?? undefined } : {}),
      ...(beneficiaryId.value === keepBeneficiary ? {} : { beneficiaryId: beneficiaryId.value }),
    }
  }
  if (type === 'UNKNOWN_CATEGORY') return categoryId.value ? { categoryId: categoryId.value } : null
  if (type === 'POSSIBLE_DUPLICATE') return { duplicateDecision: duplicateDecision.value }
  if (type === 'RECEIPT_TOTAL_MISMATCH' && editTotals.value) {
    if (!receipt.value || reconciled.value?.difference !== 0n) return null
    const corrections: NonNullable<InboxDecision['corrections']> = []
    for (const item of receipt.value.items ?? []) {
      const input = lineTotals.value[item.id] ?? ''
      if (input === (item.reviewedTotalPrice ?? item.totalPrice)) continue
      const totalPrice = toApiSignedAmount(input)
      if (totalPrice === null) return null
      corrections.push({ itemId: item.id, totalPrice })
    }
    return corrections.length ? { corrections } : null
  }
  return {}
})

watch(accountId, (id) => {
  if (paymentInstrumentId.value && !cards.value.some((card) => card.id === paymentInstrumentId.value && card.accountId === id)) {
    paymentInstrumentId.value = null
  }
})
watch(paymentInstrumentId, (id) => {
  const card = cards.value.find((item) => item.id === id)
  if (card && card.holderPersonIds.length === 1 && !payerPersonId.value) {
    payerPersonId.value = card.holderPersonIds[0] ?? null
  }
})

async function loadOptions() {
  if (!needsAccount && type !== 'UNKNOWN_CATEGORY') return
  try {
    loading.value = true
    loadError.value = ''
    if (needsAccount) {
      const [list, people, instruments] = await Promise.all([
        api<Account[]>('GET', '/accounts?minimumAccess=WRITE'),
        api<PersonName[]>('GET', '/persons/names'),
        listPaymentInstruments({ minimumAccess: 'WRITE' }),
      ])
      accounts.value = list.filter(isReceiptAccount)
      persons.value = people
      cards.value = instruments
    } else {
      categories.value = await api<Category[]>('GET', '/categories')
    }
  } catch (error) {
    loadError.value = errorText(error, t)
  } finally {
    loading.value = false
  }
}

async function loadReceipt() {
  const id = props.item.context.receiptId
  if (!id || receipt.value || loading.value) return
  loading.value = true
  loadError.value = ''
  try {
    receipt.value = await api<Receipt>('GET', `/receipts/${id}`)
    lineTotals.value = Object.fromEntries(
      (receipt.value.items ?? []).map((item) => [
        item.id,
        item.reviewedTotalPrice ?? item.totalPrice,
      ]),
    )
  } catch (error) {
    loadError.value = errorText(error, t)
  } finally {
    loading.value = false
  }
}

watch(editTotals, (value) => {
  if (value) void loadReceipt()
})
onMounted(loadOptions)
</script>

<template>
  <UiDialog :model-value="true" :title="t('inbox.types.' + type)" placement="editor" :busy="busy" @update:model-value="emit('close')">
    <div class="monet-form">
      <strong v-if="item.context.name">{{ item.context.name }}</strong>
      <p v-if="loading" class="monet-muted" role="status">{{ t('common.loading') }}</p>
      <div v-if="loadError" class="monet-notice monet-notice--error" role="alert">
        {{ loadError }}
        <button type="button" class="monet-button" @click="editTotals ? loadReceipt() : loadOptions()">{{ t('common.reload') }}</button>
      </div>
      <UiPicker v-if="type === 'UNKNOWN_CATEGORY'" v-model="categoryId" :label="t('inbox.chooseCategory')"
        :items="categoryOptions" :disabled="busy || loading" />

      <template v-if="needsAccount">
        <template v-if="type === 'UNREADABLE_QR'">
          <p v-if="typeof item.payload?.fileName === 'string'">{{ item.payload.fileName }}</p>
          <UiInput v-model="qrCode" :label="t('inbox.code')" :hint="t('inbox.codeHint')"
            :error="qrCode.trim() && !qrPayload ? t('receipts.upload.manualInvalid') : undefined"
            maxlength="60" autocomplete="off" autocapitalize="characters" :disabled="busy" />
        </template>
        <UiPicker v-model="accountId" :label="t('inbox.account')"
          :items="accounts.map(({ name, id }) => ({ title: name, value: id }))" :disabled="busy || loading" />
        <UiPicker v-if="accountCards.length" v-model="paymentInstrumentId" :label="t('paymentInstruments.card')"
          :items="accountCards" :placeholder="t('paymentInstruments.directAccount')" clearable :disabled="busy || loading" />
        <UiPicker v-model="payerPersonId" :label="t('paymentInstruments.payer')"
          :items="persons.map(({ id, name }) => ({ title: name, value: id }))"
          :placeholder="t('paymentInstruments.unknownPayer')" clearable :disabled="busy || loading" />
        <UiSelect v-model="beneficiaryId" :label="t('inbox.beneficiary')" :items="beneficiaryOptions"
          :empty="t('common.household')" :disabled="busy || loading" />
        <p v-if="!loading && !loadError && !accounts.length">{{ t('receipts.upload.noAccounts') }}</p>
      </template>

      <fieldset v-if="type === 'POSSIBLE_DUPLICATE'" class="monet-options" :disabled="busy">
        <legend class="monet-visually-hidden">{{ t('inbox.types.POSSIBLE_DUPLICATE') }}</legend>
        <label class="monet-check"><input v-model="duplicateDecision" type="radio" value="CONFIRM" />{{ t('inbox.confirmDuplicate') }}</label>
        <label class="monet-check"><input v-model="duplicateDecision" type="radio" value="KEEP_BOTH" />{{ t('inbox.keepSeparate') }}</label>
      </fieldset>

      <template v-if="type === 'RECEIPT_TOTAL_MISMATCH'">
        <p v-if="typeof item.payload?.lineTotal === 'string' && item.context.totalAmount" class="monet-number">
          {{ t('inbox.lineVsReceipt', {
            lines: formatMoney(item.payload.lineTotal, 'EUR', locale),
            receipt: formatMoney(item.context.totalAmount, 'EUR', locale),
          }) }}
        </p>
        <label class="monet-check"><input v-model="editTotals" type="checkbox" :disabled="busy" />{{ t('inbox.correctLineTotals') }}</label>
        <p v-if="reconciled" class="monet-number" aria-live="polite">
          {{ t('capture.lineDifference', {
            lines: formatMoney(fromMoneyCents(reconciled.sum), 'EUR', locale),
            difference: formatMoney(fromMoneyCents(reconciled.difference), 'EUR', locale),
          }) }}
        </p>
        <p v-if="!editTotals">{{ t('capture.keepReceiptTotal') }}</p>
        <template v-if="editTotals && receipt">
          <UiInput v-for="line in receipt.items" :key="line.id" :model-value="lineTotals[line.id] ?? ''" :label="line.rawName"
            :hint="t('inbox.printedAmount', { amount: formatMoney(line.totalPrice, 'EUR', locale) })"
            inputmode="decimal" :disabled="busy" @update:model-value="lineTotals[line.id] = $event" />
        </template>
      </template>

      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="busy" @click="emit('close')">{{ t('common.cancel') }}</button>
        <button v-if="['UNKNOWN_CATEGORY', 'FAILED_IMPORT', 'UNREADABLE_QR'].includes(type)" type="button" class="monet-button"
          :disabled="busy" @click="emit('dismiss')">{{ t('inbox.' + dismissKey) }}</button>
        <button type="button" class="monet-button" :disabled="busy || !decision"
          @click="decision && emit('prepare', decision)">{{ t('inbox.useInBulk') }}</button>
        <button type="button" class="monet-button monet-button--primary" :disabled="busy || !decision" :aria-busy="busy"
          @click="decision && emit('resolve', decision)">{{ t('inbox.' + resolveKey) }}</button>
      </footer>
    </div>
  </UiDialog>
</template>
