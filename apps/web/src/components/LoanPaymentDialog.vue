<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { Account, Category } from '@/api/types'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import { categoryPaths } from '@/utils/categories'
import { errorText } from '@/utils/errors'
import { formatMoney, fromMoneyCents, moneyCents, todayIso } from '@/utils/money'

const props = defineProps<{ account: Account; accounts: Account[] }>()
const emit = defineEmits<{ closed: []; updated: [] }>()
const { t, locale } = useI18n()

const sourceAccounts = computed(() =>
  props.accounts.filter(
    (item) =>
      (item.type === 'BANK' || item.type === 'CASH' || item.type === 'SAVINGS') &&
      item.currency === props.account.currency &&
      !item.archived &&
      item.access === 'WRITE',
  ),
)

const remainingPrincipal = computed(() => (props.account.balance.startsWith('-') ? props.account.balance.slice(1) : '0.00'))

function parseNonNegative(raw: string): bigint | null {
  const trimmed = raw.trim().replace(',', '.')
  if (!trimmed) return 0n
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(trimmed)) return null
  return moneyCents(trimmed)
}

const initialPrincipal = (): string => {
  const monthly = props.account.loan?.monthlyPayment
  const remCents = moneyCents(remainingPrincipal.value) ?? 0n
  if (monthly) {
    const monthlyCents = moneyCents(monthly) ?? 0n
    if (remCents > 0n && remCents < monthlyCents) return remainingPrincipal.value
    return monthly
  }
  return remCents > 0n ? remainingPrincipal.value : ''
}

const fromAccountId = ref<string | null>(sourceAccounts.value[0]?.id ?? null)
const principalAmount = ref(initialPrincipal())
const interestAmount = ref('0.00')
const occurredOn = ref(todayIso())
const categoryId = ref<string | null>(null)
const description = ref(t('accounts.loan.defaultNote'))
const categories = ref<Category[]>([])
const busy = ref(false)
const error = ref('')

const principalCents = computed(() => parseNonNegative(principalAmount.value ?? ''))
const interestCents = computed(() => parseNonNegative(interestAmount.value ?? ''))
const totalCents = computed(() =>
  principalCents.value !== null && interestCents.value !== null ? principalCents.value + interestCents.value : null,
)
const hasInterest = computed(() => (interestCents.value ?? 0n) > 0n)
const categoryChoices = computed(() => categoryPaths(categories.value, locale.value))
const canSubmit = computed(() =>
  Boolean(fromAccountId.value && occurredOn.value && totalCents.value !== null && totalCents.value > 0n),
)

onMounted(async () => {
  try {
    categories.value = await api<Category[]>('GET', '/categories')
  } catch {
    categories.value = []
  }
})

async function submit(): Promise<void> {
  if (!canSubmit.value || !fromAccountId.value || principalCents.value === null || interestCents.value === null || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api('POST', `/accounts/${props.account.id}/loan-payments`, {
      fromAccountId: fromAccountId.value,
      occurredOn: occurredOn.value,
      principalAmount: fromMoneyCents(principalCents.value),
      interestAmount: fromMoneyCents(interestCents.value),
      ...(hasInterest.value && categoryId.value ? { categoryId: categoryId.value } : {}),
      description: description.value.trim() || null,
    })
    emit('updated')
    emit('closed')
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiDialog :model-value="true" :title="t('accounts.loan.recordPaymentTitle')" placement="editor" :busy="busy" @update:model-value="emit('closed')">
    <form class="monet-form" @submit.prevent="submit">
      <p class="monet-muted">
        {{ account.name }} ·
        <span class="monet-number">
          {{ t('accounts.loan.remainingPrincipal', { amount: formatMoney(remainingPrincipal, account.currency, locale) }) }}
        </span>
      </p>
      <p v-if="!sourceAccounts.length" class="monet-notice monet-notice--warning">
        {{ t('accounts.loan.noMatchingSource', { currency: account.currency }) }}
      </p>
      <template v-else>
        <UiPicker
          v-model="fromAccountId"
          :label="t('accounts.loan.fromAccount')"
          :disabled="busy"
          :items="sourceAccounts.map(({ id, name, balance, currency }) => ({ value: id, title: `${name} (${formatMoney(balance, currency, locale)})` }))"
        />
        <div class="monet-form__grid">
          <UiInput
            v-model="principalAmount"
            :label="`${t('accounts.loan.principalAmount')} (${account.currency})`"
            inputmode="decimal"
            :disabled="busy"
          />
          <UiInput
            v-model="interestAmount"
            :label="`${t('accounts.loan.interestAmount')} (${account.currency})`"
            inputmode="decimal"
            :disabled="busy"
          />
        </div>
        <p v-if="totalCents !== null && totalCents > 0n" class="monet-muted monet-number">
          {{ t('accounts.loan.totalPayment', { amount: formatMoney(fromMoneyCents(totalCents), account.currency, locale) }) }}
        </p>
        <div class="monet-form__grid">
          <UiInput v-model="occurredOn" :label="t('accounts.loan.paymentDate')" type="date" :disabled="busy" />
          <UiPicker
            v-if="hasInterest && categoryChoices.length"
            v-model="categoryId"
            :label="t('accounts.loan.interestCategory')"
            :items="categoryChoices"
            clearable
            :disabled="busy"
          />
        </div>
        <UiInput v-model="description" :label="t('accounts.loan.paymentNote')" maxlength="500" :disabled="busy" />
      </template>
      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="busy" @click="emit('closed')">{{ t('common.cancel') }}</button>
        <button
          v-if="sourceAccounts.length"
          type="submit"
          class="monet-button monet-button--primary"
          :disabled="busy || !canSubmit"
          :aria-busy="busy"
        >
          {{ t('accounts.loan.recordPayment') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>
