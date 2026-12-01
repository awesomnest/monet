<script setup lang="ts">
import { X } from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { backupWarnings, type BackupOverview } from '@/api/backups'
import type { ReceiptBatchHistoryItem, UpcomingEventSeries, UpcomingEventsResponse } from '@/api/types'
import { api } from '@/api/client'
import ReportingPage from '@/components/reporting/ReportingPage.vue'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const router = useRouter()
const { t, locale } = useI18n()
const historical = ref<ReceiptBatchHistoryItem | null>(null)
const warnings = ref<string[]>([])
const upcomingEvents = ref<UpcomingEventSeries[]>([])
const dismissedSeries = ref<Record<string, boolean>>({})

const visibleUpcoming = computed(() =>
  upcomingEvents.value.filter((item) => !dismissedSeries.value[item.seriesId]),
)

const dateFormat = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeZone: 'UTC' }),
)

onMounted(() => {
  if (!auth.canUseMoney) {
    void router.replace({ name: 'upload' })
  } else {
    void api<ReceiptBatchHistoryItem[]>('GET', '/receipts/batch/history').then((jobs) => {
      historical.value = jobs.find(({ status }) => status === 'UPLOAD_INCOMPLETE' || status === 'PROCESSING') ?? null
    }).catch(() => undefined)
    void api<UpcomingEventsResponse>('GET', '/events/upcoming').then((res) => {
      upcomingEvents.value = res.items
    }).catch(() => undefined)
  }
  if (auth.isAdmin) {
    void api<BackupOverview>('GET', '/backups')
      .then((data) => { warnings.value = backupWarnings(data) })
      .catch(() => undefined)
  }
})
</script>

<template>
  <div v-if="auth.canUseMoney" class="monet-workspace dashboard-home">
    <div v-if="historical" class="monet-notice">
      <p>{{ t(historical.status === 'UPLOAD_INCOMPLETE' ? 'historical.incomplete' : 'historical.background') }}</p>
      <RouterLink :to="{ name: 'receipt-batch', params: { jobId: historical.jobId } }">{{ t('historical.openJob') }}</RouterLink>
    </div>
    <div v-for="warning in warnings" :key="warning" class="monet-notice monet-notice--warning">
      <p>{{ t(warning) }}</p>
      <RouterLink :to="{ name: 'settings-backup' }">{{ t('settings.backup') }}</RouterLink>
    </div>
    <div
      v-for="ev in visibleUpcoming"
      :key="ev.seriesId"
      class="monet-notice monet-actions monet-between"
      role="status"
    >
      <div>
        <p>
          {{
            t('events.seasonalBannerTitle', {
              name: ev.existingEventName ?? ev.suggestedName,
              days: ev.daysUntil,
              date: dateFormat.format(new Date(ev.targetDate)),
            })
          }}
        </p>
        <RouterLink :to="{ name: 'events' }">{{ t('events.seasonalBannerAction') }}</RouterLink>
      </div>
      <button
        type="button"
        class="monet-icon-button monet-button--quiet"
        :aria-label="t('common.close')"
        @click="dismissedSeries[ev.seriesId] = true"
      >
        <X :size="16" aria-hidden="true" />
      </button>
    </div>
    <ReportingPage dashboard />
  </div>
</template>

<style scoped>
.dashboard-home { display: grid; gap: .85rem; }
.dashboard-home a { color: inherit; text-underline-offset: .2em; }
</style>
