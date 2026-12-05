<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  createTransactionRule,
  deleteTransactionRule,
  listTransactionRules,
  testTransactionRules,
  updateTransactionRule,
  type TransactionRule,
  type TransactionRuleField,
  type TransactionRuleMatch,
  type TransactionRuleMatchMode,
} from '@/api/transactionRules'
import type { Account, Category } from '@/api/types'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'

const { t, locale } = useI18n()

const rules = ref<TransactionRule[]>([])
const accounts = ref<Account[]>([])
const categories = ref<Category[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')

const editingId = ref<string | null>(null)
const name = ref('')
const priority = ref(100)
const isActive = ref(true)
const accountId = ref<string | null>(null)
const transactionType = ref<'EXPENSE' | 'INCOME' | null>(null)
const field = ref<TransactionRuleField>('COUNTERPARTY')
const matchMode = ref<TransactionRuleMatchMode>('CONTAINS')
const pattern = ref('')
const categoryId = ref<string | null>(null)
const cleanDescription = ref('')

const testCounterparty = ref('')
const testDescription = ref('')
const testIban = ref('')
const testResult = ref<{ checked: boolean; match: TransactionRuleMatch | null }>({ checked: false, match: null })

const fieldOptions = computed((): { value: TransactionRuleField; title: string }[] => [
  { value: 'COUNTERPARTY', title: t('transactionRules.fields.COUNTERPARTY') },
  { value: 'DESCRIPTION', title: t('transactionRules.fields.DESCRIPTION') },
  { value: 'IBAN', title: t('transactionRules.fields.IBAN') },
])
const modeOptions = computed((): { value: TransactionRuleMatchMode; title: string }[] => [
  { value: 'CONTAINS', title: t('transactionRules.modes.CONTAINS') },
  { value: 'EXACT', title: t('transactionRules.modes.EXACT') },
  { value: 'REGEX', title: t('transactionRules.modes.REGEX') },
])
const typeOptions = computed((): { value: 'ANY' | 'EXPENSE' | 'INCOME'; title: string }[] => [
  { value: 'ANY', title: t('transactionRules.anyType') },
  { value: 'EXPENSE', title: t('transactions.types.EXPENSE') },
  { value: 'INCOME', title: t('transactions.types.INCOME') },
])
const accountOptions = computed(() =>
  accounts.value.filter((a) => !a.archived && a.access === 'WRITE').map((a) => ({ value: a.id, title: `${a.name} (${a.currency})` })),
)
const categoryOptions = computed(() =>
  categories.value.map((c) => ({ value: c.id, title: locale.value === 'sk' ? c.nameSk : c.nameEn })),
)

const categoryName = (id: string | null) => {
  if (!id) return null
  const c = categories.value.find((item) => item.id === id)
  return c ? (locale.value === 'sk' ? c.nameSk : c.nameEn) : null
}

function resetForm(): void {
  editingId.value = null
  name.value = ''
  priority.value = 100
  isActive.value = true
  accountId.value = null
  transactionType.value = null
  field.value = 'COUNTERPARTY'
  matchMode.value = 'CONTAINS'
  pattern.value = ''
  categoryId.value = null
  cleanDescription.value = ''
}

function startEdit(rule: TransactionRule): void {
  editingId.value = rule.id
  name.value = rule.name
  priority.value = rule.priority
  isActive.value = rule.isActive
  accountId.value = rule.accountId
  transactionType.value = rule.transactionType
  field.value = rule.field
  matchMode.value = rule.matchMode
  pattern.value = rule.pattern
  categoryId.value = rule.categoryId
  cleanDescription.value = rule.cleanDescription ?? ''
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [ruleRes, accRes, catRes] = await Promise.all([
      listTransactionRules(),
      api<Account[]>('GET', '/accounts'),
      api<Category[]>('GET', '/categories'),
    ])
    rules.value = ruleRes.items
    accounts.value = accRes
    categories.value = catRes
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}

async function submit(): Promise<void> {
  if (!name.value.trim() || !pattern.value.trim() || saving.value) return
  saving.value = true
  error.value = ''
  const payload = {
    name: name.value.trim(),
    priority: Number(priority.value) || 100,
    isActive: isActive.value,
    accountId: accountId.value,
    transactionType: transactionType.value,
    field: field.value,
    matchMode: matchMode.value,
    pattern: pattern.value.trim(),
    categoryId: categoryId.value,
    cleanDescription: cleanDescription.value.trim() || null,
  }
  try {
    if (editingId.value) {
      await updateTransactionRule(editingId.value, payload)
    } else {
      await createTransactionRule(payload)
    }
    resetForm()
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

async function toggleActive(rule: TransactionRule): Promise<void> {
  error.value = ''
  try {
    await updateTransactionRule(rule.id, { isActive: !rule.isActive })
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  }
}

async function removeRule(rule: TransactionRule): Promise<void> {
  error.value = ''
  try {
    await deleteTransactionRule(rule.id)
    if (editingId.value === rule.id) resetForm()
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  }
}

async function runTest(): Promise<void> {
  error.value = ''
  try {
    const res = await testTransactionRules({
      counterparty: testCounterparty.value || null,
      description: testDescription.value || null,
      iban: testIban.value || null,
    })
    testResult.value = { checked: true, match: res.match }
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
      <h2>{{ t('transactionRules.title') }}</h2>
      <p class="monet-muted">{{ t('transactionRules.subtitle') }}</p>
    </header>

    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

    <form class="monet-panel monet-form" @submit.prevent="submit">
      <h3>{{ editingId ? t('transactionRules.editTitle') : t('transactionRules.newTitle') }}</h3>
      <div class="monet-form__grid">
        <label class="monet-field">
          <span>{{ t('transactionRules.name') }}</span>
          <input v-model="name" class="monet-input" maxlength="120" required />
        </label>
        <label class="monet-field">
          <span>{{ t('transactionRules.priority') }}</span>
          <input v-model.number="priority" class="monet-input" type="number" min="1" max="10000" />
        </label>
        <UiSelect
          :model-value="field"
          :label="t('transactionRules.field')"
          :items="fieldOptions"
          @update:model-value="(v) => { field = v as TransactionRuleField }"
        />
        <UiSelect
          :model-value="matchMode"
          :label="t('transactionRules.matchMode')"
          :items="modeOptions"
          @update:model-value="(v) => { matchMode = v as TransactionRuleMatchMode }"
        />
        <label class="monet-field">
          <span>{{ t('transactionRules.pattern') }}</span>
          <input v-model="pattern" class="monet-input" maxlength="200" required />
        </label>
        <UiSelect
          :model-value="transactionType ?? 'ANY'"
          :label="t('transactions.type')"
          :items="typeOptions"
          @update:model-value="(v) => { transactionType = v === 'ANY' ? null : (v as 'EXPENSE' | 'INCOME') }"
        />
        <UiPicker
          v-model="accountId"
          :label="t('transactions.account')"
          :items="accountOptions"
          :placeholder="t('transactionRules.allAccounts')"
          clearable
        />
        <UiPicker
          v-model="categoryId"
          :label="t('transactions.category')"
          :items="categoryOptions"
          clearable
        />
        <label class="monet-field">
          <span>{{ t('transactionRules.cleanDescription') }}</span>
          <input v-model="cleanDescription" class="monet-input" maxlength="500" />
        </label>
      </div>
      <div class="monet-actions">
        <button type="submit" class="monet-button monet-button--primary" :disabled="saving">
          {{ editingId ? t('common.save') : t('transactionRules.addRule') }}
        </button>
        <button v-if="editingId" type="button" class="monet-button" @click="resetForm">
          {{ t('common.cancel') }}
        </button>
      </div>
    </form>

    <div class="monet-panel monet-form">
      <h3>{{ t('transactionRules.testerTitle') }}</h3>
      <div class="monet-form__grid">
        <label class="monet-field">
          <span>{{ t('transactionRules.fields.COUNTERPARTY') }}</span>
          <input v-model="testCounterparty" class="monet-input" />
        </label>
        <label class="monet-field">
          <span>{{ t('transactionRules.fields.DESCRIPTION') }}</span>
          <input v-model="testDescription" class="monet-input" />
        </label>
        <label class="monet-field">
          <span>{{ t('transactionRules.fields.IBAN') }}</span>
          <input v-model="testIban" class="monet-input" />
        </label>
      </div>
      <div class="monet-actions">
        <button type="button" class="monet-button" @click="runTest">{{ t('transactionRules.runTest') }}</button>
        <span v-if="testResult.checked && testResult.match" class="monet-status">
          {{ t('transactionRules.testMatched', { name: testResult.match.ruleName }) }}
          <template v-if="categoryName(testResult.match.categoryId)"> · {{ categoryName(testResult.match.categoryId) }}</template>
        </span>
        <span v-else-if="testResult.checked" class="monet-muted">{{ t('transactionRules.testNoMatch') }}</span>
      </div>
    </div>

    <div class="monet-panel monet-stack">
      <p v-if="loading" class="monet-muted">{{ t('common.loading') }}</p>
      <p v-else-if="!rules.length" class="monet-muted">{{ t('transactionRules.empty') }}</p>
      <ul v-else class="rules-list" role="list">
        <li v-for="rule in rules" :key="rule.id" class="rules-item" :class="{ 'rules-item--inactive': !rule.isActive }">
          <div class="monet-stack">
            <strong>{{ rule.name }} <small class="monet-muted">#{{ rule.priority }}</small></strong>
            <small class="monet-muted">
              {{ t(`transactionRules.fields.${rule.field}`) }} · {{ t(`transactionRules.modes.${rule.matchMode}`) }} · <code>{{ rule.pattern }}</code>
              <template v-if="rule.category"> → {{ locale === 'sk' ? rule.category.nameSk : rule.category.nameEn }}</template>
              <template v-if="rule.account"> · {{ rule.account.name }}</template>
            </small>
          </div>
          <div class="monet-actions">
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
.rules-list { list-style: none; padding: 0; margin: 0; }
.rules-item { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.65rem 0; border-block-end: 1px solid var(--monet-divider); }
.rules-item:last-child { border-block-end: none; }
.rules-item--inactive { opacity: 0.6; }
</style>
