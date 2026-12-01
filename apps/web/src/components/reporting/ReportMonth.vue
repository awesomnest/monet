<script setup lang="ts">
import { CalendarDays, ChevronLeft, ChevronRight } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { shiftMonth } from './reporting-values'

const props = defineProps<{ maximum: string }>()
const month = defineModel<string>({ required: true })
const { t, locale } = useI18n()
const minimum = '0001-02'
const open = ref(false)
const year = ref('')
const monthNumber = ref('')
const language = computed(() => locale.value === 'sk' ? 'sk-SK' : 'en-GB')
const label = computed(() => new Intl.DateTimeFormat(language.value, {
  year: 'numeric', month: 'long', timeZone: 'UTC',
}).format(new Date(`${month.value}-01T00:00:00Z`)))
const monthNames = computed(() => {
  const format = new Intl.DateTimeFormat(language.value, { month: 'long', timeZone: 'UTC' })
  return Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1).padStart(2, '0'),
    title: format.format(new Date(Date.UTC(2024, index, 1))),
  }))
})
const candidate = computed(() => `${year.value.padStart(4, '0')}-${monthNumber.value}`)
const valid = computed(() => /^\d{1,4}$/.test(year.value) && candidate.value >= minimum && candidate.value <= props.maximum)

watch(open, (visible) => {
  if (!visible) return
  year.value = String(Number(month.value.slice(0, 4)))
  monthNumber.value = month.value.slice(-2)
})

function choose() {
  if (!valid.value) return
  month.value = candidate.value
  open.value = false
}
</script>

<template>
  <div class="month-control" role="group" :aria-label="t('reporting.month')">
    <button type="button" class="monet-icon-button" :disabled="month <= minimum"
      :aria-label="t('reporting.previousMonth')" @click="month = shiftMonth(month, -1)">
      <ChevronLeft :size="18" aria-hidden="true" />
    </button>
    <UiDialog v-model="open" :title="t('reporting.month')" placement="editor">
      <template #trigger>
        <button type="button" class="monet-button monet-button--primary month-display" :aria-label="t('reporting.pickMonth', { month: label })">
          {{ label }}<CalendarDays :size="17" aria-hidden="true" />
        </button>
      </template>
      <form class="monet-form" @submit.prevent="choose">
        <div class="monet-form__grid">
          <UiSelect v-model="monthNumber" :items="monthNames" :label="t('reporting.month')" />
          <UiInput v-model="year" :label="t('reporting.year')" inputmode="numeric" maxlength="4" required />
        </div>
        <p v-if="!valid" class="monet-notice monet-notice--error" role="status">{{ t('reporting.invalidMonth') }}</p>
        <footer class="monet-form__footer">
          <button type="submit" class="monet-button monet-button--primary" :disabled="!valid">{{ t('reporting.showMonth') }}</button>
        </footer>
      </form>
    </UiDialog>
    <button type="button" class="monet-icon-button" :disabled="month >= maximum"
      :aria-label="t('reporting.nextMonth')" @click="month = shiftMonth(month, 1)">
      <ChevronRight :size="18" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.month-control { display: flex; gap: 2px; align-items: stretch; max-width: 100%; }
.month-display { min-width: min(11rem, calc(100% - 92px)); justify-content: space-between; }
.month-control > .monet-icon-button { flex: none; }
</style>
