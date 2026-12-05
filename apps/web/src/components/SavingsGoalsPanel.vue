<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  allocateSavingsGoal,
  archiveSavingsGoal,
  createSavingsGoal,
  listSavingsGoals,
  type SavingsGoal,
  type SavingsGoalAccountSummary,
} from '@/api/savingsGoals'
import type { Account } from '@/api/types'
import UiPicker from '@/components/ui/UiPicker.vue'
import { errorText } from '@/utils/errors'

const { t } = useI18n()

const goals = ref<SavingsGoal[]>([])
const summaries = ref<SavingsGoalAccountSummary[]>([])
const accounts = ref<Account[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')

const accountId = ref<string | null>(null)
const name = ref('')
const targetAmount = ref('')
const allocatedAmount = ref('')
const targetDate = ref('')
const isEmergencyFund = ref(false)
const deltaByGoal = ref<Record<string, string>>({})

const eligibleAccounts = computed(() =>
  accounts.value
    .filter((a) => !a.archived && a.access === 'WRITE' && (a.type === 'SAVINGS' || a.type === 'CASH' || a.type === 'BANK'))
    .map((a) => ({ value: a.id, title: `${a.name} (${a.currency})` })),
)

const summaryByAccount = computed(() => new Map(summaries.value.map((s) => [s.accountId, s])))

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [goalRes, accRes] = await Promise.all([
      listSavingsGoals(),
      api<Account[]>('GET', '/accounts'),
    ])
    goals.value = goalRes.items
    summaries.value = goalRes.accountSummaries
    accounts.value = accRes
    if (!accountId.value) {
      accountId.value = eligibleAccounts.value[0]?.value ?? null
    }
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}

async function submit(): Promise<void> {
  if (!accountId.value || !name.value.trim() || !targetAmount.value.trim() || saving.value) return
  saving.value = true
  error.value = ''
  try {
    await createSavingsGoal({
      accountId: accountId.value,
      name: name.value.trim(),
      targetAmount: targetAmount.value.trim(),
      allocatedAmount: allocatedAmount.value.trim() || undefined,
      targetDate: targetDate.value || null,
      isEmergencyFund: isEmergencyFund.value,
    })
    name.value = ''
    targetAmount.value = ''
    allocatedAmount.value = ''
    targetDate.value = ''
    isEmergencyFund.value = false
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

async function applyDelta(goal: SavingsGoal): Promise<void> {
  const delta = (deltaByGoal.value[goal.id] ?? '').trim()
  if (!delta) return
  error.value = ''
  try {
    await allocateSavingsGoal(goal.id, { delta })
    deltaByGoal.value = { ...deltaByGoal.value, [goal.id]: '' }
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  }
}

async function removeGoal(goal: SavingsGoal): Promise<void> {
  error.value = ''
  try {
    await archiveSavingsGoal(goal.id)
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
      <h2>{{ t('savingsGoals.title') }}</h2>
      <p class="monet-muted">{{ t('savingsGoals.subtitle') }}</p>
    </header>

    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

    <form class="monet-panel monet-form" @submit.prevent="submit">
      <h3>{{ t('savingsGoals.newTitle') }}</h3>
      <div class="monet-form__grid">
        <UiPicker v-model="accountId" :label="t('transactions.account')" :items="eligibleAccounts" />
        <label class="monet-field">
          <span>{{ t('savingsGoals.name') }}</span>
          <input v-model="name" class="monet-input" maxlength="120" required />
        </label>
        <label class="monet-field">
          <span>{{ t('savingsGoals.targetAmount') }}</span>
          <input v-model="targetAmount" class="monet-input" inputmode="decimal" required />
        </label>
        <label class="monet-field">
          <span>{{ t('savingsGoals.allocatedAmount') }}</span>
          <input v-model="allocatedAmount" class="monet-input" inputmode="decimal" placeholder="0.00" />
        </label>
        <label class="monet-field">
          <span>{{ t('savingsGoals.targetDate') }}</span>
          <input v-model="targetDate" class="monet-input" type="date" />
        </label>
        <label class="monet-check">
          <input v-model="isEmergencyFund" type="checkbox" />
          <span>{{ t('savingsGoals.isEmergencyFund') }}</span>
        </label>
      </div>
      <div class="monet-actions">
        <button type="submit" class="monet-button monet-button--primary" :disabled="saving">
          {{ t('savingsGoals.addGoal') }}
        </button>
      </div>
    </form>

    <div class="monet-panel monet-stack">
      <p v-if="loading" class="monet-muted">{{ t('common.loading') }}</p>
      <p v-else-if="!goals.length" class="monet-muted">{{ t('savingsGoals.empty') }}</p>
      <ul v-else class="goals-list" role="list">
        <li v-for="goal in goals" :key="goal.id" class="goals-item">
          <div class="monet-stack goals-item__main">
            <div class="monet-actions">
              <strong>{{ goal.name }}</strong>
              <span v-if="goal.isEmergencyFund" class="monet-status">{{ t('savingsGoals.emergencyBadge') }}</span>
              <span class="monet-muted">{{ goal.account.name }}</span>
            </div>
            <div class="goals-bar" aria-hidden="true">
              <div class="goals-bar__fill" :style="{ width: `${Math.min(100, Number(goal.progressPct))}%` }" />
            </div>
            <small class="monet-muted monet-number">
              {{ goal.allocatedAmount }} / {{ goal.targetAmount }} {{ goal.account.currency }} ({{ goal.progressPct }}%)
              <template v-if="goal.requiredMonthlySaving"> · {{ t('savingsGoals.monthlyNeeded', { amount: `${goal.requiredMonthlySaving} ${goal.account.currency}` }) }}</template>
              <template v-if="summaryByAccount.get(goal.accountId)">
                · {{ t('savingsGoals.unallocated', { amount: `${summaryByAccount.get(goal.accountId)!.unallocatedBalance} ${goal.account.currency}` }) }}
              </template>
            </small>
          </div>
          <div class="monet-actions">
            <input
              :value="deltaByGoal[goal.id] ?? ''"
              class="monet-input goals-delta"
              inputmode="decimal"
              :placeholder="t('savingsGoals.deltaPlaceholder')"
              @input="(e) => { deltaByGoal = { ...deltaByGoal, [goal.id]: (e.target as HTMLInputElement).value } }"
            />
            <button type="button" class="monet-button" @click="applyDelta(goal)">{{ t('savingsGoals.allocate') }}</button>
            <button type="button" class="monet-button monet-button--quiet" @click="removeGoal(goal)">{{ t('common.delete') }}</button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.goals-list { list-style: none; padding: 0; margin: 0; }
.goals-item { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.75rem 0; border-block-end: 1px solid var(--monet-divider); }
.goals-item:last-child { border-block-end: none; }
.goals-item__main { flex: 1 1 16rem; min-width: 0; }
.goals-bar { height: 0.45rem; background: var(--monet-surface-subtle, rgba(128,128,128,0.2)); border-radius: 999px; overflow: hidden; }
.goals-bar__fill { height: 100%; background: var(--monet-accent, #ea580c); }
.goals-delta { width: 6.5rem; }
</style>
