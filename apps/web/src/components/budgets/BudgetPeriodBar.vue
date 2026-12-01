<script setup lang="ts">
import { CalendarDays, ChevronLeft, ChevronRight } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BudgetCadence } from '@/api/budgets'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import {
  currentBudgetPeriod,
  formatBudgetPeriodLabel,
  isValidBudgetPeriod,
  isoWeekFromDate,
  periodBounds,
  shiftBudgetPeriod,
} from '@/utils/budgetPeriods'

const props = defineProps<{
  cadence: BudgetCadence
  disabled?: boolean
}>()

const period = defineModel<string>({ required: true })
const { t, locale } = useI18n()

const open = ref(false)
const draftDate = ref('')
const draftMonth = ref('')
const draftYear = ref('')

const language = computed(() => (locale.value === 'sk' ? 'sk-SK' : 'en-GB'))
const current = computed(() => currentBudgetPeriod(props.cadence))
const isCurrent = computed(() => period.value === current.value)
const label = computed(() => formatBudgetPeriodLabel(props.cadence, period.value, locale.value))

const monthNames = computed(() => {
  const format = new Intl.DateTimeFormat(language.value, { month: 'long', timeZone: 'UTC' })
  return Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1).padStart(2, '0'),
    title: format.format(new Date(Date.UTC(2024, index, 1))),
  }))
})

const candidate = computed(() => {
  if (props.cadence === 'DAILY') return draftDate.value
  if (props.cadence === 'WEEKLY') {
    return isValidBudgetPeriod('DAILY', draftDate.value) ? isoWeekFromDate(draftDate.value).period : ''
  }
  if (props.cadence === 'MONTHLY') {
    return /^\d{1,4}$/.test(draftYear.value)
      ? `${draftYear.value.padStart(4, '0')}-${draftMonth.value}`
      : ''
  }
  return /^\d{1,4}$/.test(draftYear.value) ? draftYear.value.padStart(4, '0') : ''
})

const valid = computed(() => Boolean(candidate.value) && isValidBudgetPeriod(props.cadence, candidate.value))

watch(open, (visible) => {
  if (!visible) return
  if (props.cadence === 'DAILY') {
    draftDate.value = period.value
  } else if (props.cadence === 'WEEKLY') {
    draftDate.value = periodBounds('WEEKLY', period.value).from
  } else if (props.cadence === 'MONTHLY') {
    draftYear.value = String(Number(period.value.slice(0, 4)))
    draftMonth.value = period.value.slice(5, 7)
  } else {
    draftYear.value = String(Number(period.value))
  }
})

function step(delta: number) {
  period.value = shiftBudgetPeriod(props.cadence, period.value, delta)
}

function choose() {
  if (!valid.value) return
  period.value = candidate.value
  open.value = false
}
</script>

<template>
  <div class="period-bar" role="group" :aria-label="t('budgets.periodControl')">
    <button
      type="button"
      class="monet-icon-button"
      :disabled="disabled"
      :aria-label="t('budgets.previousPeriod')"
      @click="step(-1)"
    >
      <ChevronLeft :size="18" aria-hidden="true" />
    </button>

    <UiDialog v-model="open" :title="t('budgets.choosePeriod')" placement="editor">
      <template #trigger>
        <button
          type="button"
          class="monet-button period-bar__display monet-number"
          :disabled="disabled"
          :aria-label="t('budgets.pickPeriod', { period: label })"
        >
          <span>{{ label }}</span>
          <CalendarDays :size="17" aria-hidden="true" />
        </button>
      </template>

      <form class="monet-form" @submit.prevent="choose">
        <template v-if="cadence === 'DAILY' || cadence === 'WEEKLY'">
          <UiInput
            v-model="draftDate"
            type="date"
            :label="t(cadence === 'WEEKLY' ? 'budgets.pickWeekDate' : 'budgets.pickDate')"
            required
          />
          <p v-if="cadence === 'WEEKLY' && valid" class="monet-muted monet-small monet-number">
            {{ formatBudgetPeriodLabel('WEEKLY', candidate, locale) }}
          </p>
        </template>
        <div v-else-if="cadence === 'MONTHLY'" class="monet-form__grid">
          <UiSelect v-model="draftMonth" :items="monthNames" :label="t('reporting.month')" />
          <UiInput v-model="draftYear" :label="t('reporting.year')" inputmode="numeric" maxlength="4" required />
        </div>
        <UiInput
          v-else
          v-model="draftYear"
          :label="t('reporting.year')"
          inputmode="numeric"
          maxlength="4"
          required
        />

        <p v-if="!valid" class="monet-notice monet-notice--error" role="status">
          {{ t('errors.INVALID_BUDGET_PERIOD') }}
        </p>

        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button type="button" class="monet-button" @click="open = false">
            {{ t('common.cancel') }}
          </button>
          <button type="submit" class="monet-button monet-button--primary" :disabled="!valid">
            {{ t('budgets.showPeriod') }}
          </button>
        </footer>
      </form>
    </UiDialog>

    <button
      type="button"
      class="monet-icon-button"
      :disabled="disabled"
      :aria-label="t('budgets.nextPeriod')"
      @click="step(1)"
    >
      <ChevronRight :size="18" aria-hidden="true" />
    </button>

    <button
      v-if="!isCurrent"
      type="button"
      class="monet-button period-bar__current"
      :disabled="disabled"
      @click="period = current"
    >
      {{ t('budgets.currentPeriod') }}
    </button>
  </div>
</template>

<style scoped>
.period-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 2px;
  max-width: 100%;
}
.period-bar__display {
  min-width: min(14rem, calc(100% - 92px));
  justify-content: space-between;
}
.period-bar__current {
  margin-inline-start: 0.375rem;
}
</style>
