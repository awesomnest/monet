<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  BUDGET_CADENCES,
  type BudgetAveragesResponse,
  type BudgetCadence,
  type BudgetItem,
  type BudgetUpdateScope,
  type CreateBudgetPayload,
  type UpdateBudgetPayload,
} from '@/api/budgets'
import type { Category } from '@/api/types'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import {
  budgetCadenceEquivalents,
  currentBudgetPeriod,
  formatBudgetPeriodLabel,
  isValidBudgetPeriod,
} from '@/utils/budgetPeriods'
import { categoryPaths } from '@/utils/categories'
import { formatMoney, toApiAmount } from '@/utils/money'

export interface BudgetEditorPrefill {
  cadence: BudgetCadence
  period: string
  categoryId: string | null
  limitEur?: string
  scope?: 'CATEGORY' | 'OVERALL'
}

const props = defineProps<{
  editing: BudgetItem | null
  prefill: BudgetEditorPrefill | null
  categories: Category[]
  averages: BudgetAveragesResponse | null
  saving: boolean
  formError: string
}>()

const open = defineModel<boolean>({ required: true })

const emit = defineEmits<{
  create: [payload: CreateBudgetPayload]
  update: [id: string, payload: UpdateBudgetPayload]
}>()

const { t, locale } = useI18n()

const scope = ref<'CATEGORY' | 'OVERALL'>('CATEGORY')
const cadence = ref<BudgetCadence>('MONTHLY')
const period = ref('')
const categoryId = ref<string | null>(null)
const limit = ref('')
const isRecurring = ref(true)
const hasEndPeriod = ref(false)
const endsPeriod = ref('')
const editScope = ref<BudgetUpdateScope>('FORWARD')

const categoryItems = computed(() =>
  categoryPaths(
    props.categories.filter((c) => !c.deleted),
    locale.value,
  ).map(({ value, title }) => ({ value, title })),
)

const amount = computed(() => toApiAmount(limit.value))
const money = (value: string) => formatMoney(value, 'EUR', locale.value)

const effectivePeriod = computed(() =>
  props.editing
    ? props.editing.period
    : isValidBudgetPeriod(cadence.value, period.value)
      ? period.value
      : currentBudgetPeriod(cadence.value),
)

const periodDisplay = computed(() =>
  formatBudgetPeriodLabel(cadence.value, effectivePeriod.value, locale.value),
)

const editingTitle = computed(() => {
  if (!props.editing) return ''
  if (props.editing.categoryId === null) return t('budgets.overallTitle')
  const match = categoryItems.value.find((item) => item.value === props.editing?.categoryId)
  if (match) return match.title
  if (!props.editing.category) return ''
  return locale.value === 'sk' ? props.editing.category.nameSk : props.editing.category.nameEn
})

const averageHint = computed(() => {
  if (!props.averages) return ''
  const monthlyAvg =
    scope.value === 'OVERALL'
      ? props.averages.overallMonthlyAvgEur
      : categoryId.value
        ? props.averages.byCategoryMonthlyAvgEur[categoryId.value]
        : undefined
  if (!monthlyAvg) return ''
  const eq = budgetCadenceEquivalents('MONTHLY', monthlyAvg)
  if (!eq) return ''
  return t('budgets.averageHint', {
    months: props.averages.monthsUsed,
    amount: money(eq[cadence.value]),
    unit: t(`budgets.perCadence.${cadence.value}`),
  })
})

const equivalentsText = computed(() => {
  if (!amount.value) return ''
  const eq = budgetCadenceEquivalents(cadence.value, amount.value)
  if (!eq) return ''
  return BUDGET_CADENCES.filter((c) => c !== cadence.value)
    .map((c) => `≈ ${money(eq[c])} ${t(`budgets.perCadence.${c}`)}`)
    .join(' · ')
})

const validEndPeriod = computed(() => {
  if (!hasEndPeriod.value || !endsPeriod.value.trim()) return true
  return isValidBudgetPeriod(cadence.value, endsPeriod.value.trim())
})

const canSubmit = computed(() => {
  if (props.saving || !amount.value) return false
  if (!props.editing && scope.value === 'CATEGORY' && !categoryId.value) return false
  if (isRecurring.value && hasEndPeriod.value && !validEndPeriod.value) return false
  return true
})

watch(
  [open, () => props.editing, () => props.prefill],
  ([visible]) => {
    if (!visible) return
    if (props.editing) {
      scope.value = props.editing.categoryId === null ? 'OVERALL' : 'CATEGORY'
      cadence.value = props.editing.cadence
      period.value = props.editing.period
      categoryId.value = props.editing.categoryId
      limit.value = props.editing.limitEur
      isRecurring.value = props.editing.isRecurring
      hasEndPeriod.value = Boolean(props.editing.isRecurring && props.editing.endsOn)
      endsPeriod.value = ''
      editScope.value = props.editing.isRecurring ? 'FORWARD' : 'IN_PLACE'
      return
    }
    const nextCadence = props.prefill?.cadence ?? 'MONTHLY'
    cadence.value = nextCadence
    period.value = props.prefill?.period ?? currentBudgetPeriod(nextCadence)
    scope.value = props.prefill?.scope ?? (props.prefill?.categoryId === null ? 'OVERALL' : 'CATEGORY')
    categoryId.value = props.prefill?.categoryId ?? null
    limit.value = props.prefill?.limitEur ?? ''
    isRecurring.value = true
    hasEndPeriod.value = false
    endsPeriod.value = ''
    editScope.value = 'IN_PLACE'
  },
  { immediate: true },
)

function selectCadence(next: BudgetCadence) {
  if (props.editing) return
  cadence.value = next
  period.value =
    props.prefill && props.prefill.cadence === next
      ? props.prefill.period
      : currentBudgetPeriod(next)
  endsPeriod.value = ''
}

function submit() {
  if (!canSubmit.value || !amount.value) return
  if (props.editing) {
    const payload: UpdateBudgetPayload = {
      limitEur: amount.value,
      updatedAt: props.editing.updatedAt,
    }
    if (props.editing.isRecurring) {
      payload.scope = editScope.value
      if (editScope.value === 'FORWARD' || editScope.value === 'THIS_PERIOD') {
        payload.period = props.editing.period
      }
      if (editScope.value !== 'THIS_PERIOD' && hasEndPeriod.value && endsPeriod.value.trim()) {
        payload.endsPeriod = endsPeriod.value.trim()
      }
    }
    emit('update', props.editing.id, payload)
    return
  }

  emit('create', {
    cadence: cadence.value,
    period: effectivePeriod.value,
    categoryId: scope.value === 'OVERALL' ? null : categoryId.value,
    limitEur: amount.value,
    isRecurring: isRecurring.value,
    endsPeriod: isRecurring.value && hasEndPeriod.value && endsPeriod.value.trim() ? endsPeriod.value.trim() : null,
  })
}
</script>

<template>
  <UiDialog
    v-model="open"
    :title="t(editing ? 'budgets.edit' : 'budgets.add')"
    placement="editor"
    :busy="saving"
  >
    <form class="monet-form" @submit.prevent="submit">
      <div class="monet-stack">
        <!-- Scope & Category -->
        <template v-if="editing">
          <div class="editor-context">
            <strong>{{ editingTitle }}</strong>
            <span class="monet-muted monet-small">
              {{ t(`budgets.cadences.${editing.cadence}`) }} · {{ periodDisplay }}
            </span>
          </div>
        </template>
        <template v-else>
          <fieldset class="monet-options">
            <legend>{{ t('budgets.scope') }}</legend>
            <label class="monet-check">
              <input v-model="scope" type="radio" value="CATEGORY" :disabled="saving" />
              <span>{{ t('budgets.scopeCategory') }}</span>
            </label>
            <label class="monet-check">
              <input v-model="scope" type="radio" value="OVERALL" :disabled="saving" />
              <span>{{ t('budgets.scopeOverall') }}</span>
            </label>
          </fieldset>

          <UiPicker
            v-if="scope === 'CATEGORY'"
            v-model="categoryId"
            :label="t('catalogue.category')"
            :items="categoryItems"
            :disabled="saving"
          />
        </template>

        <!-- Cadence picker (on create) -->
        <div v-if="!editing" class="monet-control">
          <span>{{ t('budgets.cadence') }}</span>
          <div class="cadence-grid" role="group" :aria-label="t('budgets.cadence')">
            <button
              v-for="item in BUDGET_CADENCES"
              :key="item"
              type="button"
              class="monet-button"
              :aria-pressed="cadence === item"
              :disabled="saving"
              @click="selectCadence(item)"
            >
              {{ t(`budgets.cadences.${item}`) }}
            </button>
          </div>
        </div>

        <!-- Limit EUR + Hints -->
        <div class="monet-stack monet-tight">
          <UiInput
            v-model="limit"
            :label="t('budgets.limitInput')"
            inputmode="decimal"
            maxlength="16"
            :disabled="saving"
            autofocus
          />
          <p v-if="averageHint" class="monet-muted monet-small monet-number">{{ averageHint }}</p>
          <p v-if="equivalentsText" class="monet-muted monet-small monet-number">{{ equivalentsText }}</p>
        </div>

        <!-- Recurrence choice (on create) -->
        <fieldset v-if="!editing" class="monet-options editor-fieldset">
          <legend>{{ t('budgets.schedule') }}</legend>
          <label class="monet-check">
            <input v-model="isRecurring" type="radio" :value="true" :disabled="saving" />
            <span>{{ t(`budgets.repeatEvery.${cadence}`) }}</span>
          </label>
          <label class="monet-check">
            <input v-model="isRecurring" type="radio" :value="false" :disabled="saving" />
            <span>{{ t('budgets.onlyForPeriod', { period: periodDisplay }) }}</span>
          </label>
        </fieldset>

        <!-- Edit scope (on recurring edit) -->
        <fieldset v-if="editing && editing.isRecurring" class="monet-options editor-fieldset">
          <legend>{{ t('budgets.applyChangeTo') }}</legend>
          <label class="monet-check">
            <input v-model="editScope" type="radio" value="FORWARD" :disabled="saving" />
            <span>{{ t('budgets.editScopeForward', { period: periodDisplay }) }}</span>
          </label>
          <label class="monet-check">
            <input v-model="editScope" type="radio" value="THIS_PERIOD" :disabled="saving" />
            <span>{{ t('budgets.editScopeThisPeriod', { period: periodDisplay }) }}</span>
          </label>
          <label class="monet-check">
            <input v-model="editScope" type="radio" value="IN_PLACE" :disabled="saving" />
            <span>{{ t('budgets.editScopeAll') }}</span>
          </label>
        </fieldset>

        <!-- Optional end period for recurring schedules -->
        <div v-if="isRecurring && (!editing || editScope !== 'THIS_PERIOD')" class="monet-stack monet-tight">
          <label class="monet-check">
            <input v-model="hasEndPeriod" type="checkbox" :disabled="saving" />
            <span>{{ t('budgets.setEndPeriod') }}</span>
          </label>
          <UiInput
            v-if="hasEndPeriod"
            v-model="endsPeriod"
            :label="t('budgets.endPeriodLabel')"
            :placeholder="t(`budgets.periodPlaceholder.${cadence}`)"
            :disabled="saving"
          />
          <p v-if="hasEndPeriod && endsPeriod && !validEndPeriod" class="monet-error monet-small">
            {{ t('errors.INVALID_BUDGET_PERIOD') }}
          </p>
        </div>

        <div v-if="formError" class="monet-notice monet-notice--error" role="alert">
          {{ formError }}
        </div>
      </div>

      <footer class="monet-form__footer">
        <div class="monet-spacer" aria-hidden="true"></div>
        <button type="button" class="monet-button" :disabled="saving" @click="open = false">
          {{ t('common.cancel') }}
        </button>
        <button
          type="submit"
          class="monet-button monet-button--primary"
          :aria-busy="saving"
          :disabled="!canSubmit"
        >
          {{ t('common.save') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>

<style scoped>
.cadence-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.375rem;
}
@media (max-width: 460px) {
  .cadence-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.editor-context {
  display: grid;
  gap: 0.125rem;
  border: 1px solid var(--monet-divider);
  padding: 0.625rem 0.75rem;
  background: var(--monet-rail);
}
.editor-fieldset {
  flex-direction: column;
  align-items: flex-start;
  padding-block: 0.375rem;
}
</style>
