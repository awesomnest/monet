<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { TransactionSource, TransactionType } from '@/api/types'
import UiInput from './ui/UiInput.vue'
import UiPicker from './ui/UiPicker.vue'
import UiSelect from './ui/UiSelect.vue'

type Choice = { value: string; title: string }
defineProps<{ accounts: Choice[]; categories: Choice[]; types: TransactionType[] }>()
const type = defineModel<TransactionType | null>('type', { required: true })
const source = defineModel<TransactionSource | null>('source', { required: true })
const account = defineModel<string | null>('account', { required: true })
const category = defineModel<string | null>('category', { required: true })
const from = defineModel<string>('from', { required: true })
const to = defineModel<string>('to', { required: true })
const deleted = defineModel<boolean>('deleted', { required: true })
const impact = defineModel<'CHANGED' | 'RECORD_ONLY' | null>('impact', { required: true })
const { t } = useI18n()
</script>

<template>
  <div class="monet-form__grid">
    <UiSelect v-model="type" :label="t('transactions.filterType')" :empty="t('transactions.filterAll')"
      :items="types.map((value) => ({ value, title: t(`transactions.type.${value}`) }))" />
    <UiSelect v-model="source" :label="t('transactions.filterSource')" :empty="t('transactions.filterAll')"
      :items="[{ value: 'RECEIPT', title: t('transactions.source.RECEIPT') }, { value: 'MANUAL', title: t('transactions.source.MANUAL') }]" />
    <UiPicker v-model="account" :label="t('transactions.filterAccount')" :items="accounts" :placeholder="t('transactions.filterAll')" clearable />
    <UiPicker v-model="category" :label="t('transactions.category')" :items="categories" :placeholder="t('transactions.filterAll')" clearable />
    <UiSelect v-model="impact" :label="t('balance.impact')" :empty="t('transactions.filterAll')"
      :items="[{ value: 'CHANGED', title: t('balance.CHANGED') }, { value: 'RECORD_ONLY', title: t('balance.RECORD_ONLY') }]" />
    <UiInput v-model="from" :label="t('transactions.filterFrom')" type="date" />
    <UiInput v-model="to" :label="t('transactions.filterTo')" type="date" />
    <label class="monet-check"><input v-model="deleted" type="checkbox" />{{ t('transactions.showDeleted') }}</label>
  </div>
</template>
