<script setup lang="ts">
import UiInput from '@/components/ui/UiInput.vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { PriceWarningSettings } from '@/api/types'
import { errorText } from '@/utils/errors'

const { t } = useI18n()
const settings = ref<PriceWarningSettings | null>(null)
const threshold = ref('')
const history = ref('')
const busy = ref(false)
const error = ref('')
const saved = ref(false)
const valid = computed(
  () =>
    /^\d{1,4}$/.test(threshold.value) &&
    Number(threshold.value) >= 1 &&
    Number(threshold.value) <= 1000 &&
    /^\d{1,3}$/.test(history.value) &&
    Number(history.value) >= 3 &&
    Number(history.value) <= 100,
)

function show(value: PriceWarningSettings): void {
  settings.value = value
  threshold.value = String(value.thresholdPercent)
  history.value = String(value.historySize)
}

async function load(): Promise<void> {
  busy.value = true
  saved.value = false
  error.value = ''
  try {
    show(await api<PriceWarningSettings>('GET', '/settings/price-warnings'))
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

async function save(): Promise<void> {
  if (!settings.value || !valid.value || busy.value) return
  busy.value = true
  saved.value = false
  error.value = ''
  try {
    show(
      await api<PriceWarningSettings>('PUT', '/settings/price-warnings', {
        thresholdPercent: Number(threshold.value),
        historySize: Number(history.value),
        updatedAt: settings.value.updatedAt,
      }),
    )
    saved.value = true
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="price-settings">
      <p class="monet-after">{{ t('settings.priceWarningHelp') }}</p>
      <progress v-if="busy && !settings" class="monet-progress" :aria-label="t('common.loading')"></progress>
      <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">
        {{ error }}
        <button @click="load" type="button" class="monet-button monet-button--quiet">
          {{ t('common.reload') }}
        </button>
      </div>
      <div v-if="saved" class="monet-after monet-notice monet-notice--success" role="status">
        {{ t('settings.priceWarningSaved') }}
      </div>
      <form v-if="settings" @submit.prevent="save" class="monet-form">
        <UiInput
          v-model="threshold"
          inputmode="numeric"
          :label="t('settings.priceWarningThreshold')"
          hint="1–1000"
          :disabled="busy"
          @input="saved = false"
        />
        <UiInput
          v-model="history"
          inputmode="numeric"
          :label="t('settings.priceWarningHistory')"
          hint="3–100"
          :disabled="busy"
          @input="saved = false"
        />
        <button
          type="submit"
          class="monet-button monet-button--primary"
          :aria-busy="busy"
          :disabled="!valid || busy"
        >
          {{ t('common.save') }}
        </button>
      </form>
    </div>
  </section>
</template>

<style scoped>
.price-settings {
  max-width: 40rem;
}
</style>
