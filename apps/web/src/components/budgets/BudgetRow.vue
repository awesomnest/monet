<script setup lang="ts">
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FolderTree,
  Pencil,
  Repeat,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from '@lucide/vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import type { BudgetItem, BudgetPace } from '@/api/budgets'
import { formatBudgetPeriodLabel } from '@/utils/budgetPeriods'
import { formatMoney } from '@/utils/money'

const props = defineProps<{
  item: BudgetItem
  title: string
  from: string
  to: string
  pace: BudgetPace
  disabled?: boolean
  featured?: boolean
}>()

const emit = defineEmits<{
  edit: [item: BudgetItem]
  remove: [item: BudgetItem]
}>()

const { t, locale } = useI18n()

const money = (value: string) => formatMoney(value, 'EUR', locale.value)
const isOver = computed(() => props.item.remainingEur.startsWith('-'))
const overAmount = computed(() => (isOver.value ? props.item.remainingEur.slice(1) : props.item.remainingEur))
const pctNumber = computed(() => {
  const parsed = Number(props.item.utilizationPct)
  return Number.isFinite(parsed) ? parsed : 0
})
const barWidth = computed(() => `${Math.min(100, Math.max(0, pctNumber.value))}%`)
const paceNumber = computed(() => {
  const parsed = Number(props.pace.elapsedPct)
  return Number.isFinite(parsed) ? parsed : 0
})
const showPaceMarker = computed(() => paceNumber.value > 0 && paceNumber.value < 100)

const statusTone = computed<'success' | 'warning' | 'error'>(() => {
  if (props.item.status === 'OVER_BUDGET') return 'error'
  if (props.item.status === 'NEAR_LIMIT') return 'warning'
  return 'success'
})

const scheduleLabel = computed(() => {
  if (props.item.isOverride && props.item.recurringLimitEur) {
    return t('budgets.overrideBadge', { usual: money(props.item.recurringLimitEur) })
  }
  if (props.item.isRecurring) {
    return t(`budgets.cadenceShort.${props.item.cadence}`)
  }
  return t('budgets.oneTimeBadge', {
    period: formatBudgetPeriodLabel(props.item.cadence, props.item.period, locale.value),
  })
})

const parentBudgetName = computed(() => {
  const parent = props.item.parentBudgetCategoryName
  if (!parent) return ''
  return locale.value === 'sk' ? parent.nameSk : parent.nameEn
})

const drilldownRoute = computed<RouteLocationRaw>(() => {
  if (props.item.categoryId === null) {
    return {
      name: 'transactions',
      query: { type: 'EXPENSE', from: props.from, to: props.to },
    }
  }
  if (props.item.includesChildren) {
    return {
      name: 'reports',
      query: { from: props.from, to: props.to },
    }
  }
  return {
    name: 'reports',
    query: { from: props.from, to: props.to, categoryId: props.item.categoryId },
  }
})
</script>

<template>
  <article class="budget-row" :class="{ 'budget-row--featured': featured }">
    <div class="budget-row__head">
      <div class="budget-row__meta">
        <div class="budget-row__title-line">
          <h3 class="budget-row__title">{{ title }}</h3>
          <span class="monet-status" :data-tone="statusTone">
            <XCircle v-if="item.status === 'OVER_BUDGET'" :size="14" aria-hidden="true" />
            <AlertTriangle v-else-if="item.status === 'NEAR_LIMIT'" :size="14" aria-hidden="true" />
            <CheckCircle2 v-else :size="14" aria-hidden="true" />
            {{ t(`budgets.status.${item.status}`) }}
          </span>
          <span class="monet-status">
            <SlidersHorizontal v-if="item.isOverride" :size="13" aria-hidden="true" />
            <Repeat v-else-if="item.isRecurring" :size="13" aria-hidden="true" />
            {{ scheduleLabel }}
          </span>
          <span v-if="item.includesChildren" class="monet-status">
            <FolderTree :size="13" aria-hidden="true" />
            {{ t('budgets.includesSubcategories') }}
          </span>
          <span v-if="item.coveredByParentBudget && parentBudgetName" class="monet-status">
            {{ t('budgets.subBudgetOf', { parent: parentBudgetName }) }}
          </span>
        </div>

        <p class="budget-row__figures monet-number">
          <strong>{{ money(item.spentEur) }}</strong>
          <span class="monet-muted">{{ t('budgets.ofLimit', { limit: money(item.limitEur) }) }}</span>
          <span class="monet-muted" aria-hidden="true">·</span>
          <span :class="isOver ? 'monet-error monet-strong' : 'monet-muted'">
            {{
              isOver
                ? t('budgets.overBy', { amount: money(overAmount) })
                : t('budgets.leftAmount', { amount: money(item.remainingEur) })
            }}
          </span>
        </p>
      </div>

      <div class="budget-row__actions">
        <strong
          class="budget-row__pct monet-number"
          :class="{
            'monet-error': item.status === 'OVER_BUDGET',
            'budget-row__pct--warn': item.status === 'NEAR_LIMIT',
          }"
        >
          {{ Math.round(pctNumber) }}%
        </strong>
        <RouterLink
          :to="drilldownRoute"
          class="monet-icon-button monet-button--quiet"
          :title="t(item.categoryId === null ? 'budgets.viewTransactions' : 'budgets.viewInReports')"
          :aria-label="
            t(item.categoryId === null ? 'budgets.viewTransactions' : 'budgets.viewInReports')
          "
        >
          <ArrowUpRight :size="18" aria-hidden="true" />
        </RouterLink>
        <button
          type="button"
          class="monet-icon-button monet-button--quiet"
          :title="t('common.edit')"
          :aria-label="t('budgets.editFor', { name: title })"
          :disabled="disabled"
          @click="emit('edit', item)"
        >
          <Pencil :size="18" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="monet-icon-button monet-button--quiet"
          :title="t('common.delete')"
          :aria-label="t('budgets.removeFor', { name: title })"
          :disabled="disabled"
          @click="emit('remove', item)"
        >
          <Trash2 :size="18" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div
      class="budget-row__track"
      role="progressbar"
      :aria-valuenow="Math.round(pctNumber)"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-label="t('budgets.progressLabel', { name: title, pct: Math.round(pctNumber) })"
    >
      <div
        class="budget-row__fill"
        :data-tone="statusTone"
        :style="{ width: barWidth }"
      ></div>
      <div
        v-if="showPaceMarker"
        class="budget-row__pace"
        :style="{ left: `${paceNumber}%` }"
        :title="
          t('budgets.paceTooltip', {
            elapsed: pace.elapsedDays,
            total: pace.totalDays,
            pct: pace.elapsedPct,
          })
        "
      ></div>
    </div>
  </article>
</template>

<style scoped>
.budget-row {
  display: grid;
  gap: 0.625rem;
  padding: 0.875rem 1rem;
  background: var(--monet-surface);
}
.budget-row--featured {
  border: 1px solid var(--monet-control-border);
  border-inline-start: 4px solid var(--monet-signal);
}
.budget-row__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.5rem 1rem;
}
.budget-row__meta {
  display: grid;
  gap: 0.375rem;
  min-width: 0;
  flex: 1 1 16rem;
}
.budget-row__title-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem 0.5rem;
}
.budget-row__title {
  font-size: 1rem;
  line-height: 1.3;
  font-weight: 600;
}
.budget-row__figures {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.375rem;
  font-size: 0.875rem;
}
.budget-row__actions {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  flex: none;
}
.budget-row__pct {
  min-width: 3rem;
  text-align: end;
  margin-inline-end: 0.375rem;
  font-size: 0.9375rem;
}
.budget-row__pct--warn {
  color: var(--monet-warning);
}
.budget-row__track {
  position: relative;
  width: 100%;
  height: 0.5rem;
  background: var(--monet-rail);
  border: 1px solid var(--monet-divider);
}
.budget-row__fill {
  height: 100%;
  background: var(--monet-success);
}
.budget-row__fill[data-tone='warning'] {
  background: var(--monet-warning);
}
.budget-row__fill[data-tone='error'] {
  background: var(--monet-error);
}
.budget-row__pace {
  position: absolute;
  top: -4px;
  bottom: -4px;
  width: 2px;
  background: var(--monet-text);
  opacity: 0.8;
  pointer-events: none;
}
</style>
