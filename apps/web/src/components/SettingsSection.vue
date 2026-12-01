<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, ApiError } from '@/api/client'
import { CURRENCIES, type FailedJob, type SystemSettings } from '@/api/types'
import { errorText } from '@/utils/errors'

const props = defineProps<{ section: 'currencies' | 'system' }>()
const { t, locale } = useI18n()
const settings = ref<SystemSettings | null>(null)
const loading = ref(false)
const settingsError = ref('')
const readiness = ref<'checking' | 'ready' | 'unavailable' | 'unknown'>('checking')
const failedJobs = ref<FailedJob[]>([])
const jobsError = ref('')

async function loadSettings(): Promise<void> {
  settingsError.value = ''
  try {
    settings.value = await api<SystemSettings>('GET', '/settings')
  } catch (error) {
    settingsError.value = errorText(error, t)
  }
}

async function checkReadiness(): Promise<void> {
  readiness.value = 'checking'
  try {
    const ready = await api<{ status: string }>('GET', '/ready')
    readiness.value = ready.status === 'ok' ? 'ready' : 'unknown'
  } catch (error) {
    readiness.value = error instanceof ApiError && error.status === 503 ? 'unavailable' : 'unknown'
  }
}

async function loadFailedJobs(): Promise<void> {
  jobsError.value = ''
  try {
    failedJobs.value = await api<FailedJob[]>('GET', '/settings/failed-jobs')
  } catch (error) {
    failedJobs.value = []
    jobsError.value = errorText(error, t)
  }
}

function formatJobTime(timestamp: string): string {
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(timestamp))
}

async function refresh(): Promise<void> {
  loading.value = true
  const requests = [loadSettings()]
  if (props.section === 'system') requests.push(checkReadiness(), loadFailedJobs())
  await Promise.all(requests)
  loading.value = false
}

onMounted(refresh)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div v-if="settingsError" class="monet-after monet-notice monet-notice--error" role="alert">
      {{ settingsError }}
    </div>
    <ul v-if="section === 'currencies'" class="monet-list" role="list">
      <li>
        <strong>{{ t('settings.baseCurrency') }}</strong>
        <p class="monet-muted">
          {{ settings?.baseCurrency ?? t(loading ? 'common.loading' : 'common.none') }}
        </p>
      </li>
      <li>
        <strong>{{ t('settings.supportedCurrencies') }}</strong>
        <p class="monet-muted">{{ CURRENCIES.join(' · ') }}</p>
      </li>
    </ul>
    <ul v-else class="monet-list" role="list">
      <li>
        <strong>{{ t('settings.version') }}</strong>
        <p class="monet-muted">{{ settings?.version ?? t(loading ? 'common.loading' : 'common.none') }}</p>
      </li>
      <li>
        <strong>{{ t('settings.serviceStatus') }}</strong>
        <span role="status">{{ t(`settings.readiness.${readiness}`) }}</span>
      </li>
    </ul>
    <section v-if="section === 'system'" aria-labelledby="failed-jobs" class="monet-before">
      <h2 id="failed-jobs" class="monet-after">{{ t('settings.failedJobs') }}</h2>
      <div v-if="jobsError" class="monet-notice monet-notice--error" role="alert">{{ jobsError }}</div>
      <p v-else-if="loading" role="status">{{ t('common.loading') }}</p>
      <p v-else-if="!failedJobs.length" class="monet-muted">{{ t('settings.noFailedJobs') }}</p>
      <ul v-else class="monet-list" role="list">
        <li v-for="job in failedJobs" :key="`${job.queue}/${job.id}`">
          <strong>{{ t(`settings.queueNames.${job.queue}`) }}</strong>
          <p class="monet-muted">
            {{ `${t(`settings.jobErrors.${job.reason}`)} · ${formatJobTime(job.finishedAt)}` }}
          </p>
        </li>
      </ul>
    </section>
    <button
      v-if="section === 'system' || settingsError"
      @click="refresh"
      type="button"
      class="monet-before monet-button"
      :aria-busy="loading"
      :disabled="loading"
    >
      {{ t('settings.refresh') }}
    </button>
  </section>
</template>
