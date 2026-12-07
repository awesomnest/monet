<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { createChildPocketGoal, getPocketMoneySummary, type PocketMoneySummary } from '@/api/pocketMoney'
import { errorText } from '@/utils/errors'

const { t } = useI18n()

const summary = ref<PocketMoneySummary | null>(null)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const goalName = ref('')
const goalTarget = ref('')

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    summary.value = await getPocketMoneySummary()
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}

async function addGoal(accountId: string): Promise<void> {
  if (!goalName.value.trim() || !goalTarget.value.trim() || saving.value) return
  saving.value = true
  error.value = ''
  try {
    await createChildPocketGoal({
      accountId,
      name: goalName.value.trim(),
      targetAmount: goalTarget.value.trim(),
    })
    goalName.value = ''
    goalTarget.value = ''
    await load()
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="monet-workspace monet-stack">
    <header class="monet-stack">
      <h1>{{ t('pocketMoney.title') }}</h1>
      <p class="monet-muted">{{ t('pocketMoney.subtitle') }}</p>
    </header>

    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
    <p v-if="loading" class="monet-muted">{{ t('common.loading') }}</p>
    <p v-else-if="!summary?.accounts.length" class="monet-panel monet-muted">{{ t('pocketMoney.empty') }}</p>

    <article v-for="acc in summary?.accounts ?? []" :key="acc.id" class="monet-panel monet-stack">
      <div class="pm-header">
        <div>
          <h2>{{ acc.name }}</h2>
          <small class="monet-muted">{{ t('pocketMoney.currentBalance') }}</small>
        </div>
        <strong class="pm-balance monet-number">{{ acc.balance }} {{ acc.currency }}</strong>
      </div>

      <div v-if="acc.upcomingAllowances.length" class="monet-stack">
        <h3>{{ t('pocketMoney.nextAllowance') }}</h3>
        <ul class="pm-list" role="list">
          <li v-for="rule in acc.upcomingAllowances" :key="rule.id" class="pm-row">
            <span>{{ rule.name }}</span>
            <span class="monet-number">{{ rule.nextRunOn }} · +{{ rule.amount }} {{ rule.currency }}</span>
          </li>
        </ul>
      </div>

      <div class="monet-stack">
        <h3>{{ t('pocketMoney.myGoals') }}</h3>
        <ul v-if="acc.goals.length" class="pm-list" role="list">
          <li v-for="goal in acc.goals" :key="goal.id" class="monet-stack pm-goal">
            <div class="pm-row">
              <strong>{{ goal.name }}</strong>
              <span class="monet-number">{{ goal.allocatedAmount }} / {{ goal.targetAmount }} {{ acc.currency }} ({{ goal.progressPct }}%)</span>
            </div>
            <div class="pm-bar" aria-hidden="true">
              <div class="pm-bar__fill" :style="{ width: `${Math.min(100, Number(goal.progressPct))}%` }" />
            </div>
          </li>
        </ul>
        <form class="monet-actions" @submit.prevent="addGoal(acc.id)">
          <input v-model="goalName" class="monet-input" :placeholder="t('pocketMoney.goalPlaceholder')" maxlength="120" required />
          <input v-model="goalTarget" class="monet-input pm-amount" inputmode="decimal" :placeholder="t('savingsGoals.targetAmount')" required />
          <button type="submit" class="monet-button monet-button--primary" :disabled="saving">{{ t('savingsGoals.addGoal') }}</button>
        </form>
      </div>

      <div v-if="acc.recentActivity.length" class="monet-stack">
        <h3>{{ t('pocketMoney.recentActivity') }}</h3>
        <ul class="pm-list" role="list">
          <li v-for="item in acc.recentActivity" :key="item.id" class="pm-row">
            <span>{{ item.occurredOn }} · {{ item.label }}</span>
            <strong class="monet-number">{{ item.direction === 'IN' ? '+' : '−' }}{{ item.amount }} {{ item.currency }}</strong>
          </li>
        </ul>
      </div>
    </article>
  </section>
</template>

<style scoped>
.pm-header { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; }
.pm-balance { font-size: 1.75rem; }
.pm-list { list-style: none; padding: 0; margin: 0; }
.pm-row { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.45rem 0; border-block-end: 1px solid var(--monet-divider); }
.pm-row:last-child { border-block-end: none; }
.pm-goal { padding: 0.5rem 0; }
.pm-bar { height: 0.5rem; background: var(--monet-surface-subtle, rgba(128,128,128,0.2)); border-radius: 999px; overflow: hidden; }
.pm-bar__fill { height: 100%; background: var(--monet-accent, #ea580c); }
.pm-amount { width: 8rem; }
</style>
