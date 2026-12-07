<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  approveRecurringOccurrence,
  createRecurringRule,
  deleteRecurringRule,
  listRecurringRules,
  runRecurringRuleNow,
  skipRecurringOccurrence,
  updateRecurringRule,
  type PendingRecurringOccurrence,
  type RecurringBookingMode,
  type RecurringFrequency,
  type RecurringRule,
} from '@/api/recurring'
import type { Account, Category } from '@/api/types'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'

const { t, locale } = useI18n()

const rules = ref<RecurringRule[]>([])
const pending = ref<PendingRecurringOccurrence[]>([])
const accounts = ref<Account[]>([])
const categories = ref<Category[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')

const editingId = ref<string | null>(null)
const name = ref('')
const frequency = ref<RecurringFrequency>('MONTHLY')
const nextRunOn = ref(new Date().toISOString().slice(0, 10))
const bookingMode = ref<RecurringBookingMode>('APPROVE_IN_INBOX')
const reminderDaysBefore = ref(3)
const type = ref<'EXPENSE' | 'INCOME' | 'TRANSFER'>('EXPENSE')
const accountId = ref<string | null>(null)
const toAccountId = ref<string | null>(null)
const amount = ref('')
const categoryId = ref<string | null>(null)
const description = ref('')

const freqOptions = computed((): { value: RecurringFrequency; title: string }[] => [
  { value: 'WEEKLY', title: t('recurring.frequencies.WEEKLY') },
  { value: 'MONTHLY', title: t('recurring.frequencies.MONTHLY') },
  { value: 'QUARTERLY', title: t('recurring.frequencies.QUARTERLY') },
  { value: 'YEARLY', title: t('recurring.frequencies.YEARLY') },
])
const modeOptions = computed((): { value: RecurringBookingMode; title: string }[] => [
  { value: 'APPROVE_IN_INBOX', title: t('recurring.modes.APPROVE_IN_INBOX') },
  { value: 'AUTO_BOOK', title: t('recurring.modes.AUTO_BOOK') },
])
const typeOptions = computed((): { value: 'EXPENSE' | 'INCOME' | 'TRANSFER'; title: string }[] => [
  { value: 'EXPENSE', title: t('transactions.types.EXPENSE') },
  { value: 'INCOME', title: t('transactions.types.INCOME') },
  { value: 'TRANSFER', title: t('transactions.types.TRANSFER') },
])
const accountOptions = computed(() =>
  accounts.value.filter((a) => !a.archived && a.access === 'WRITE').map((a) => ({ value: a.id, title: `${a.name} (${a.currency})` })),
)
const categoryOptions = computed(() =>
  categories.value.map((c) => ({ value: c.id, title: locale.value === 'sk' ? c.nameSk : c.nameEn })),
)

function resetForm(): void {
  editingId.value = null
  name.value = ''
  frequency.value = 'MONTHLY'
  nextRunOn.value = new Date().toISOString().slice(0, 10)
  bookingMode.value = 'APPROVE_IN_INBOX'
  reminderDaysBefore.value = 3
  type.value = 'EXPENSE'
  toAccountId.value = null
  amount.value = ''
  categoryId.value = null
  description.value = ''
}

function startEdit(rule: RecurringRule): void {
  editingId.value = rule.id
  name.value = rule.name
  frequency.value = rule.frequency
  nextRunOn.value = rule.nextRunOn
  bookingMode.value = rule.bookingMode
  reminderDaysBefore.value = rule.reminderDaysBefore
  type.value = rule.type
  accountId.value = rule.accountId
  toAccountId.value = rule.toAccountId
  amount.value = rule.amount
  categoryId.value = rule.categoryId
  description.value = rule.description ?? ''
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [recRes, accRes, catRes] = await Promise.all([
      listRecurringRules(),
      api<Account[]>('GET', '/accounts'),
      api<Category[]>('GET', '/categories'),
    ])
    rules.value = recRes.items
    pending.value = recRes.pendingOccurrences
    accounts.value = accRes
    categories.value = catRes
    if (!accountId.value) {
      accountId.value = accRes.find((a) => !a.archived && a.access === 'WRITE')?.id ?? null
    }
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}

async function submit(): Promise<void> {
  if (!name.value.trim() || !accountId.value || !amount.value.trim() || saving.value) return
  saving.value = true
  error.value = ''
  try {
    if (editingId.value) {
      await updateRecurringRule(editingId.value, {
        name: name.value.trim(),
        frequency: frequency.value,
        nextRunOn: nextRunOn.value,
        bookingMode: bookingMode.value,
        reminderDaysBefore: Number(reminderDaysBefore.value) || 0,
        amount: amount.value.trim(),
        categoryId: categoryId.value,
        description: description.value.trim() || null,
      })
    } else {
      await createRecurringRule({
        name: name.value.trim(),
        frequency: frequency.value,
        nextRunOn: nextRunOn.value,
        bookingMode: bookingMode.value,
        reminderDaysBefore: Number(reminderDaysBefore.value) || 0,
        type: type.value,
        accountId: accountId.value,
        toAccountId: type.value === 'TRANSFER' ? toAccountId.value : null,
        amount: amount.value.trim(),
        categoryId: type.value === 'TRANSFER' ? null : categoryId.value,
        description: description.value.trim() || null,
      })
    }
    resetForm()
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

async function toggleActive(rule: RecurringRule): Promise<void> {
  error.value = ''
  try {
    await updateRecurringRule(rule.id, { isActive: !rule.isActive })
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  }
}

async function bookNow(rule: RecurringRule): Promise<void> {
  error.value = ''
  try {
    await runRecurringRuleNow(rule.id)
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  }
}

async function removeRule(rule: RecurringRule): Promise<void> {
  error.value = ''
  try {
    await deleteRecurringRule(rule.id)
    if (editingId.value === rule.id) resetForm()
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  }
}

async function approve(occ: PendingRecurringOccurrence): Promise<void> {
  error.value = ''
  try {
    await approveRecurringOccurrence(occ.id)
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  }
}

async function skip(occ: PendingRecurringOccurrence): Promise<void> {
  error.value = ''
  try {
    await skipRecurringOccurrence(occ.id)
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="monet-stack">
    <header class="monet-stack">
      <h2>{{ t('recurring.title') }}</h2>
      <p class="monet-muted">{{ t('recurring.subtitle') }}</p>
    </header>

    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

    <div v-if="pending.length" class="monet-panel monet-stack">
      <h3>{{ t('recurring.pendingTitle') }}</h3>
      <ul class="recurring-list" role="list">
        <li v-for="occ in pending" :key="occ.id" class="recurring-item">
          <div class="monet-stack">
            <strong>{{ occ.ruleName }}</strong>
            <small class="monet-muted monet-number">{{ occ.dueOn }} · {{ occ.amount }} {{ occ.currency }}</small>
          </div>
          <div class="monet-actions">
            <button type="button" class="monet-button monet-button--primary" @click="approve(occ)">
              {{ t('recurring.approve') }}
            </button>
            <button type="button" class="monet-button monet-button--quiet" @click="skip(occ)">
              {{ t('recurring.skip') }}
            </button>
          </div>
        </li>
      </ul>
    </div>

    <form class="monet-panel monet-form" @submit.prevent="submit">
      <h3>{{ editingId ? t('recurring.editTitle') : t('recurring.newTitle') }}</h3>
      <div class="monet-form__grid">
        <label class="monet-field">
          <span>{{ t('recurring.name') }}</span>
          <input v-model="name" class="monet-input" maxlength="120" required />
        </label>
        <UiSelect
          :model-value="frequency"
          :label="t('recurring.frequency')"
          :items="freqOptions"
          @update:model-value="(v) => { frequency = v as RecurringFrequency }"
        />
        <label class="monet-field">
          <span>{{ t('recurring.nextRunOn') }}</span>
          <input v-model="nextRunOn" class="monet-input" type="date" required />
        </label>
        <UiSelect
          :model-value="bookingMode"
          :label="t('recurring.bookingMode')"
          :items="modeOptions"
          @update:model-value="(v) => { bookingMode = v as RecurringBookingMode }"
        />
        <UiSelect
          v-if="!editingId"
          :model-value="type"
          :label="t('transactions.type')"
          :items="typeOptions"
          @update:model-value="(v) => { type = v as 'EXPENSE' | 'INCOME' | 'TRANSFER' }"
        />
        <UiPicker
          v-if="!editingId"
          v-model="accountId"
          :label="t('transactions.account')"
          :items="accountOptions"
        />
        <UiPicker
          v-if="!editingId && type === 'TRANSFER'"
          v-model="toAccountId"
          :label="t('transactions.toAccount')"
          :items="accountOptions"
        />
        <label class="monet-field">
          <span>{{ t('transactions.amount') }}</span>
          <input v-model="amount" class="monet-input" inputmode="decimal" required />
        </label>
        <UiPicker
          v-if="type !== 'TRANSFER'"
          v-model="categoryId"
          :label="t('transactions.category')"
          :items="categoryOptions"
          clearable
        />
        <label class="monet-field">
          <span>{{ t('recurring.reminderDaysBefore') }}</span>
          <input v-model.number="reminderDaysBefore" class="monet-input" type="number" min="0" max="30" />
        </label>
      </div>
      <div class="monet-actions">
        <button type="submit" class="monet-button monet-button--primary" :disabled="saving">
          {{ editingId ? t('common.save') : t('recurring.addRule') }}
        </button>
        <button v-if="editingId" type="button" class="monet-button" @click="resetForm">{{ t('common.cancel') }}</button>
      </div>
    </form>

    <div class="monet-panel monet-stack">
      <p v-if="loading" class="monet-muted">{{ t('common.loading') }}</p>
      <p v-else-if="!rules.length" class="monet-muted">{{ t('recurring.empty') }}</p>
      <ul v-else class="recurring-list" role="list">
        <li v-for="rule in rules" :key="rule.id" class="recurring-item" :class="{ 'recurring-item--inactive': !rule.isActive }">
          <div class="monet-stack">
            <strong>{{ rule.name }} · <span class="monet-number">{{ rule.amount }} {{ rule.currency }}</span></strong>
            <small class="monet-muted">
              {{ t(`recurring.frequencies.${rule.frequency}`) }} · {{ t('recurring.nextRunOn') }}: {{ rule.nextRunOn }} · {{ t(`recurring.modes.${rule.bookingMode}`) }} · {{ rule.account.name }}
            </small>
          </div>
          <div class="monet-actions">
            <button type="button" class="monet-button monet-button--quiet" @click="bookNow(rule)">
              {{ t('recurring.bookNow') }}
            </button>
            <button type="button" class="monet-button monet-button--quiet" @click="toggleActive(rule)">
              {{ rule.isActive ? t('transactionRules.disable') : t('transactionRules.enable') }}
            </button>
            <button type="button" class="monet-button monet-button--quiet" @click="startEdit(rule)">
              {{ t('common.edit') }}
            </button>
            <button type="button" class="monet-button monet-button--quiet" @click="removeRule(rule)">
              {{ t('common.delete') }}
            </button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.recurring-list { list-style: none; padding: 0; margin: 0; }
.recurring-item { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.65rem 0; border-block-end: 1px solid var(--monet-divider); }
.recurring-item:last-child { border-block-end: none; }
.recurring-item--inactive { opacity: 0.6; }
</style>
