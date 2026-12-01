<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { backupWarnings, type BackupOverview, type BackupRecord, type BackupStatus } from '@/api/backups'
import { api, apiDownload, ApiError } from '@/api/client'
import { errorText } from '@/utils/errors'

const { locale, t } = useI18n()
const overview = ref<BackupOverview | null>(null)
const loading = ref(false)
const busy = ref(false)
const downloading = ref<string | null>(null)
const loadError = ref('')
const actionError = ref('')
const notice = ref('')
const submitted = ref<{ id: string; restore: boolean } | null>(null)
const restore = ref<BackupRecord | null>(null)
const restoreDialog = ref(false)

const latest = computed(() => overview.value?.backups[0])
const pending = computed(() => submitted.value || overview.value?.backups.some((row) =>
  row.status === 'PENDING' || row.cloudStatus === 'PENDING' || row.restoreStatus === 'PENDING',
))
let refreshTimer: ReturnType<typeof setInterval> | undefined

function formatTime(value: string) {
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

function statusText(status: BackupStatus, error?: string | null) {
  return t(`backups.status.${status === 'PENDING' && error ? 'RETRYING' : status}`)
}

function statusColor(status: BackupStatus) {
  if (status === 'VERIFIED') return 'success'
  if (status === 'FAILED') return 'error'
  if (status === 'PENDING') return 'info'
  return undefined
}

function failureText(error: unknown) {
  const key = error instanceof ApiError ? `backups.errors.${error.code}` : ''
  return key && t(key) !== key ? t(key) : errorText(error, t)
}

async function refresh() {
  if (loading.value) return
  loading.value = true
  loadError.value = ''
  try {
    overview.value = await api<BackupOverview>('GET', '/backups')
    if (submitted.value) {
      const record = overview.value.backups.find((row) => row.id === submitted.value?.id)
      if (record && (submitted.value.restore ? record.restoreStatus : record.status) !== 'PENDING') {
        submitted.value = null
        notice.value = ''
      }
    }
  } catch (error) {
    loadError.value = failureText(error)
  } finally {
    loading.value = false
  }
}

async function start(path: string, message: string) {
  busy.value = true
  notice.value = ''
  actionError.value = ''
  try {
    const { id } = await api<{ id: string }>('POST', path)
    submitted.value = { id, restore: path.endsWith('/restore') }
    notice.value = message
    await refresh()
  } catch (error) {
    actionError.value = failureText(error)
  } finally {
    busy.value = false
  }
}

async function download(row: BackupRecord) {
  downloading.value = row.id
  actionError.value = ''
  try {
    const archive = await apiDownload(`/backups/${encodeURIComponent(row.id)}/download`)
    const url = URL.createObjectURL(archive)
    const link = document.createElement('a')
    link.href = url
    link.download = row.filename
    link.click()
    URL.revokeObjectURL(url)
  } catch (error) {
    actionError.value = failureText(error)
  } finally {
    downloading.value = null
  }
}

function confirmRestore(row: BackupRecord) {
  restore.value = row
  restoreDialog.value = true
}

function startRestore() {
  if (!restore.value) return
  restoreDialog.value = false
  void start(`/backups/${encodeURIComponent(restore.value.id)}/restore`, 'backups.restoreQueued')
}

onMounted(() => {
  void refresh()
  refreshTimer = setInterval(() => {
    if (pending.value) void refresh()
  }, 4_000)
})
onUnmounted(() => clearInterval(refreshTimer))
</script>

<template>
  <section class="monet-workspace monet-stack">
    <section aria-labelledby="backup-heading">
      <div class="monet-actions monet-between monet-after">
        <h2 id="backup-heading">{{ t('settings.backup') }}</h2>
        <div class="monet-actions">
          <button
            @click="refresh"
            type="button"
            class="monet-button"
            :aria-busy="loading && !pending"
            :disabled="loading && !pending"
          >
            {{ t('settings.refresh') }}
          </button>
          <button
            @click="start('/backups', 'backups.backupQueued')"
            type="button"
            class="monet-button monet-button--primary"
            :disabled="!overview?.enabled || busy"
          >
            {{ t('backups.create') }}
          </button>
        </div>
      </div>
      <div v-if="loadError || actionError" class="monet-after monet-notice monet-notice--error" role="alert">
        {{ loadError || actionError }}
      </div>
      <p v-if="notice" role="status" class="monet-after">{{ t(notice) }}</p>
      <div
        v-for="warning in backupWarnings(overview)"
        :key="warning"
        class="monet-after monet-notice monet-notice--warning"
        role="status"
      >
        {{ t(warning) }}
      </div>
      <div
        v-if="overview && !overview.enabled"
        class="monet-after monet-notice monet-notice--warning"
        role="status"
      >
        {{ t('backups.setup') }}
      </div>
      <template v-if="overview">
        <div class="monet-after monet-form__grid">
          <div class="monet-grid-cell">
            <section class="monet-stack monet-panel">
              <div class="monet-stack">
                <h3>{{ t('backups.latest') }}</h3>
                <p v-if="latest" class="monet-muted">
                  {{ statusText(latest.status, latest.error) }} · {{ formatTime(latest.createdAt) }}
                </p>
                <p v-else class="monet-muted">{{ t('backups.noBackups') }}</p>
              </div>
            </section>
          </div>
          <div class="monet-grid-cell">
            <section class="monet-stack monet-panel">
              <div class="monet-stack">
                <h3>{{ t('backups.latestCloud') }}</h3>
                <p class="monet-muted">
                  {{
                    overview.lastCloudUploadAt
                      ? formatTime(overview.lastCloudUploadAt)
                      : t('backups.noCloudUpload')
                  }}
                </p>
                <p v-if="!overview.cloudConfigured || overview.lastCloud" class="monet-muted">
                  {{
                    overview.cloudConfigured && overview.lastCloud
                      ? statusText(overview.lastCloud.cloudStatus, overview.lastCloud.cloudError)
                      : t('backups.status.DISABLED')
                  }}
                </p>
              </div>
            </section>
          </div>
        </div>
        <p v-if="overview.enabled" class="monet-after">{{ t('backups.keepPassphrase') }}</p>
        <p v-if="!overview.restoreConfigured" class="monet-after">{{ t('backups.setupRestore') }}</p>
        <div
          v-if="overview.backups.length"
          class="monet-table-scroll"
          role="region"
          tabindex="0"
          :aria-label="t('backups.history')"
        >
          <table class="monet-table">
            <caption class="monet-align-start monet-pad">
              {{ t('backups.history') }}
            </caption>
            <thead>
              <tr>
                <th scope="col">{{ t('backups.created') }}</th>
                <th scope="col">{{ t('backups.local') }}</th>
                <th scope="col">{{ t('backups.cloud') }}</th>
                <th scope="col">{{ t('backups.recovery') }}</th>
                <th scope="col">{{ t('backups.actions') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in overview.backups" :key="row.id">
                <td class="monet-pad-block">
                  <div>{{ formatTime(row.createdAt) }}</div>
                  <div class="monet-muted">{{ t(`backups.kind.${row.kind}`) }}</div>
                </td>
                <td class="monet-pad-block">
                  <span class="monet-status" :data-tone="statusColor(row.status)">
                    {{
                      row.status === 'VERIFIED' && !row.available
                        ? t('backups.expired')
                        : statusText(row.status, row.error)
                    }}
                  </span>
                  <div v-if="row.error" class="monet-error monet-before">
                    {{ t(`backups.errors.${row.error}`) }}
                  </div>
                </td>
                <td class="monet-pad-block">
                  <span class="monet-status" :data-tone="statusColor(row.cloudStatus)">
                    {{ statusText(row.cloudStatus, row.cloudError) }}
                  </span>
                  <div v-if="row.cloudError" class="monet-error monet-before">
                    {{ t(`backups.errors.${row.cloudError}`) }}
                  </div>
                </td>
                <td class="monet-pad-block">
                  <span
                    v-if="row.restoreStatus"
                    class="monet-status"
                    :data-tone="statusColor(row.restoreStatus)"
                  >
                    {{ statusText(row.restoreStatus) }}
                  </span>
                  <div v-if="row.restoredAt">{{ formatTime(row.restoredAt) }}</div>
                  <div v-if="row.restoreError" class="monet-error monet-before">
                    {{ t(`backups.errors.${row.restoreError}`) }}
                  </div>
                </td>
                <td class="monet-pad-block">
                  <div v-if="row.available" class="monet-actions monet-tight">
                    <button
                      @click="download(row)"
                      type="button"
                      class="monet-button monet-button--quiet"
                      :aria-busy="downloading === row.id"
                      :disabled="downloading !== null || downloading === row.id"
                    >
                      {{ t('backups.download') }}
                    </button>
                    <button
                      @click="confirmRestore(row)"
                      type="button"
                      class="monet-button monet-button--quiet"
                      :disabled="
                        busy ||
                        !overview.enabled ||
                        !overview.restoreConfigured ||
                        row.restoreStatus === 'PENDING'
                      "
                    >
                      {{ t('backups.restore') }}
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
      <p v-else-if="loading" role="status">{{ t('common.loading') }}</p>
      <UiDialog v-model="restoreDialog" :title="t('backups.restore')" placement="editor">
        <div class="monet-stack">
          <div class="monet-stack">{{ t('backups.restoreConfirm') }}</div>
          <footer class="monet-form__footer">
            <div class="monet-spacer" aria-hidden="true"></div>
            <button @click="restoreDialog = false" type="button" class="monet-button">
              {{ t('common.cancel') }}
            </button>
            <button @click="startRestore" type="button" class="monet-button monet-button--primary">
              {{ t('backups.restore') }}
            </button>
          </footer>
        </div>
      </UiDialog>
    </section>
  </section>
</template>
