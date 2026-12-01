<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { Account } from '@/api/types'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import { errorText } from '@/utils/errors'
import { formatMoney, todayIso, toApiAmount } from '@/utils/money'

const props = defineProps<{ account: Account; bankAccounts: Account[] }>()
const emit = defineEmits<{ closed: []; updated: [] }>()
const { t, locale } = useI18n()

const matchingBanks = computed(() =>
  props.bankAccounts.filter(
    (bank) => bank.type === 'BANK' && bank.currency === props.account.currency && !bank.archived && bank.access === 'WRITE',
  ),
)
const owedAmount = computed(() => (props.account.balance.startsWith('-') ? props.account.balance.slice(1) : ''))

const fromAccountId = ref<string | null>(matchingBanks.value[0]?.id ?? null)
const amount = ref(owedAmount.value)
const occurredOn = ref(todayIso())
const description = ref(t('accounts.creditCard.defaultNote'))
const busy = ref(false)
const error = ref('')

const canSubmit = computed(() => Boolean(fromAccountId.value && toApiAmount(amount.value ?? '') && occurredOn.value))

async function submit(): Promise<void> {
  const normalized = toApiAmount(amount.value ?? '')
  if (!canSubmit.value || !fromAccountId.value || !normalized || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api('POST', '/transactions/transfer', {
      accountId: fromAccountId.value,
      toAccountId: props.account.id,
      currency: props.account.currency,
      amount: normalized,
      occurredOn: occurredOn.value,
      description: description.value.trim() || null,
      affectsBalance: true,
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
  <UiDialog :model-value="true" :title="t('accounts.creditCard.payStatementTitle')" placement="editor" :busy="busy" @update:model-value="emit('closed')">
    <form class="monet-form" @submit.prevent="submit">
      <p class="monet-muted">
        {{ account.name }} ·
        <span class="monet-number">{{ formatMoney(account.balance, account.currency, locale) }}</span>
      </p>
      <p v-if="!matchingBanks.length" class="monet-notice monet-notice--warning">
        {{ t('accounts.creditCard.noMatchingBank', { currency: account.currency }) }}
      </p>
      <template v-else>
        <UiPicker
          v-model="fromAccountId"
          :label="t('accounts.creditCard.fromBankAccount')"
          :disabled="busy"
          :items="matchingBanks.map(({ id, name, balance, currency }) => ({ value: id, title: `${name} (${formatMoney(balance, currency, locale)})` }))"
        />
        <div class="monet-form__grid">
          <UiInput
            v-model="amount"
            :label="`${t('accounts.creditCard.paymentAmount')} (${account.currency})`"
            inputmode="decimal"
            :disabled="busy"
          />
          <UiInput v-model="occurredOn" :label="t('accounts.creditCard.paymentDate')" type="date" :disabled="busy" />
        </div>
        <UiInput v-model="description" :label="t('accounts.creditCard.paymentDescription')" maxlength="500" :disabled="busy" />
      </template>
      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="busy" @click="emit('closed')">{{ t('common.cancel') }}</button>
        <button
          v-if="matchingBanks.length"
          type="submit"
          class="monet-button monet-button--primary"
          :disabled="busy || !canSubmit"
          :aria-busy="busy"
        >
          {{ t('accounts.creditCard.payStatement') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>
