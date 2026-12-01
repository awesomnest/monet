<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { api, ApiError } from '@/api/client'
import { isReceiptAccount, type Account, type PersonName, type ReceiptBatch, type ReceiptBatchHistoryItem, type ReceiptDecisionGroup } from '@/api/types'
import HistoricalBatchSubmission from '@/components/HistoricalBatchSubmission.vue'
import ReceiptClassificationPanel from '@/components/ReceiptClassificationPanel.vue'
import BalanceImpactSelect from '@/components/BalanceImpactSelect.vue'
import { formatMoney } from '@/utils/money'
import { inboxChanged } from '@/utils/inboxUpdates'
import { errorText } from '@/utils/errors'

const props = defineProps<{ jobId?: string }>()
const { t, te, locale } = useI18n()
const router = useRouter()
const maxFiles = 100
const files = ref<File[]>([])
const accounts = ref<Account[]>([])
const selectedGroup = ref<string | null>(null)
const resultFilter = ref<string | null>(null)
const applyingBalance = ref(false)
const nextImpact = ref(true)
const confidence = ref<number | string>(90)
const validConfidence = computed(() => typeof confidence.value === 'number' && Number.isFinite(confidence.value) && confidence.value >= 0 && confidence.value <= 100)
const aiDialog = ref(false)
const aiPreview = ref(false)
const aiChoices = ref<ReceiptDecisionGroup[]>([])
const accepting = ref(false)
const actionError = ref('')
const candidates = computed(() => validConfidence.value ? (report.value?.decisions ?? []).filter(({ suggestion }) => suggestion && suggestion.confidence * 100 >= Number(confidence.value)) : [])
const unresolved = computed(() => report.value?.decisions.reduce((sum, group) => sum + group.count, 0) ?? 0)
const problems = computed(() => report.value?.items.filter((item) => item.status === 'FAILED' && !item.receiptId).length ?? 0)
const filtered = computed(() => (report.value?.items ?? []).filter((item) => {
  if (resultFilter.value === 'notFound') return item.failureReason === 'FS_NOT_FOUND'
  if (resultFilter.value === 'unreadable') return item.status === 'FAILED' && !item.receiptId
  return !resultFilter.value || item.status === resultFilter.value
}))
const persons = ref<PersonName[]>([])
const history = ref<ReceiptBatchHistoryItem[]>([])
const report = ref<ReceiptBatch | null>(null)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const uploadError = ref('')
const uploadingJobId = ref<string | null>(null)
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined

const hasInbox = computed(() =>
  report.value?.items.some((item) => item.inboxItem?.status === 'OPEN'),
)
const awaitingUpload = computed(() => report.value?.status === 'AWAITING_UPLOAD')
const uploading = computed(
  () => uploadingJobId.value !== null && uploadingJobId.value === props.jobId,
)
const progress = computed(() => {
  const batch = report.value
  return batch?.total ? (100 * (batch.total - batch.counts.pending)) / batch.total : 0
})
const dateFormat = computed(
  () =>
    new Intl.DateTimeFormat(locale.value, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Europe/Bratislava',
    }),
)

function failureText(reason: string): string {
  const key = `receipts.failure.${reason}`
  return te(key) ? t(key) : errorText({ code: reason }, t)
}

async function loadForm(request: number): Promise<void> {
  const [accountList, personList, recentBatches] = await Promise.all([
    api<Account[]>('GET', '/accounts?minimumAccess=WRITE'),
    api<PersonName[]>('GET', '/persons/names'),
    api<ReceiptBatchHistoryItem[]>('GET', '/receipts/batch/history'),
  ])
  if (request !== generation) return
  accounts.value = accountList.filter(isReceiptAccount)
  persons.value = personList
  history.value = recentBatches
}

async function loadReport(jobId: string, request: number): Promise<void> {
  const result = await api<ReceiptBatch>('GET', `/receipts/batch/${jobId}`)
  if (request !== generation) return
  report.value = result
  if (result.status === 'AWAITING_UPLOAD' || result.status === 'UPLOAD_INCOMPLETE') return
  uploadError.value = ''
  if (result.status === 'COMPLETED') return
  const delay = result.pause
    ? Math.max(1_000, Math.min(30_000, Date.parse(result.pause.resumeAt) - Date.now()))
    : 2_000
  timer = setTimeout(() => void load(), delay)
}

async function load(): Promise<void> {
  clearTimeout(timer)
  const request = ++generation
  loading.value = true
  error.value = ''
  try {
    if (props.jobId) {
      await loadReport(props.jobId, request)
      if (report.value?.draft && !accounts.value.length) await loadForm(request)
    }
    else await loadForm(request)
  } catch (cause) {
    if (request === generation) {
      error.value = errorText(cause, t)
      if (
        report.value &&
        report.value.status !== 'COMPLETED' &&
        (!(cause instanceof ApiError) || cause.status >= 500)
      ) {
        timer = setTimeout(() => void load(), 5_000)
      }
    }
  } finally {
    if (request === generation) loading.value = false
  }
}

function selectPhotos(event: Event): void {
  files.value = Array.from((event.target as HTMLInputElement).files ?? [])
}

async function submit(): Promise<void> {
  const jobId = props.jobId
  if (
    saving.value ||
    loading.value ||
    !jobId || !awaitingUpload.value ||
    !files.value?.length ||
    files.value.length > maxFiles
  )
    return
  const form = new FormData()
  for (const file of files.value) form.append('images', file)
  saving.value = true
  uploadError.value = ''
  uploadingJobId.value = jobId
  try {
    await api('POST', `/receipts/batch?${new URLSearchParams({ jobId })}`, form)
    if (!isShowingBatch(jobId)) return
    files.value = []
    await load()
  } catch (cause) {
    if (!isShowingBatch(jobId)) return
    // A lost upload response may still mean the server accepted this batch.
    await load()
    if (!isShowingBatch(jobId)) return
    if (report.value && !awaitingUpload.value) {
      files.value = []
      return
    }
    uploadError.value =
      cause instanceof ApiError && cause.status === 413
        ? t('receipts.batch.uploadTooLarge')
        : errorText(cause, t)
  } finally {
    uploadingJobId.value = null
    saving.value = false
  }
}

async function classified(): Promise<void> {
  selectedGroup.value = null
  await load()
  selectedGroup.value = report.value?.decisions[0]?.itemId ?? null
}

function previewAi(): void {
  if (!validConfidence.value) return
  aiChoices.value = [...candidates.value]
  aiPreview.value = true
  actionError.value = ''
}

async function approveAi(): Promise<void> {
  if (accepting.value || !aiPreview.value || !aiChoices.value.length) return
  const ids = aiChoices.value.flatMap((group) => group.suggestion ? [group.suggestion.id] : [])
  accepting.value = true
  actionError.value = ''
  try {
    let failed = 0
    for (let offset = 0; offset < ids.length; offset += 100) {
      const result = await api<{ success: boolean }[]>('POST', '/inbox/bulk-resolve', { ids: ids.slice(offset, offset + 100) })
      failed += result.filter((entry) => !entry.success).length
    }
    aiDialog.value = false
    inboxChanged()
    await load()
    if (failed) actionError.value = t('historical.someSuggestionsChanged', { count: failed })
  } catch (e) {
    actionError.value = errorText(e, t)
  } finally {
    accepting.value = false
  }
}

async function applyImpact(): Promise<void> {
  if (!props.jobId || !report.value || saving.value) return
  saving.value = true
  actionError.value = ''
  try {
    await api('PUT', `/receipts/batch/${props.jobId}/balance-impact`, { affectsBalance: nextImpact.value })
    applyingBalance.value = false
    await load()
  } catch (e) {
    actionError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

function isShowingBatch(jobId: string): boolean {
  const current = router.currentRoute.value
  return current.name === 'receipt-batch' && current.params.jobId === jobId
}

watch(
  () => props.jobId,
  (jobId) => {
    if (jobId !== uploadingJobId.value) files.value = []
    uploadError.value = ''
    report.value = null
    selectedGroup.value = null
    resultFilter.value = null
    void load()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  generation++
  clearTimeout(timer)
})
</script>

<template>
  <section class="monet-workspace monet-stack">
    <header class="monet-toolbar batch-heading">
      <h1>{{ t('receipts.batch.title') }}</h1>
      <RouterLink class="monet-button" :to="jobId ? { name: 'receipt-batch', params: { jobId: '' } } : { name: 'transactions', query: { tab: 'unbooked' } }">
        {{ t(jobId ? 'receipts.batch.history' : 'transactions.unbookedTab') }}
      </RouterLink>
    </header>
    <div v-if="error || uploadError" class="monet-notice monet-notice--error monet-actions" role="alert">
      {{ error || uploadError }}
      <button v-if="jobId" type="button" class="monet-button" @click="load">{{ t('common.reload') }}</button>
    </div>
    <p v-if="loading && !report && !uploading" class="monet-notice" role="status">{{ t('common.loading') }}</p>

    <HistoricalBatchSubmission v-if="!jobId || report?.draft" :key="jobId ?? 'new'" :accounts="accounts" :persons="persons"
      :report="report ?? undefined" @submitted="load" />

    <div v-if="uploading" class="monet-panel monet-stack" role="status">
      <p>{{ t('receipts.batch.uploading') }}</p>
      <progress class="monet-progress" :aria-label="t('receipts.batch.uploading')" />
    </div>
    <form v-else-if="awaitingUpload" class="monet-panel monet-form" @submit.prevent="submit">
      <label class="monet-control">
        <span>{{ t('receipts.batch.photos') }}</span>
        <input class="monet-control__input" type="file" multiple accept="image/jpeg,image/png,image/heic,image/heif,.jpg,.jpeg,.png,.heic,.heif"
          :disabled="saving" @change="selectPhotos" />
        <small>{{ t('receipts.batch.photoLimit', { count: maxFiles }) }}</small>
      </label>
      <p v-if="files.length > maxFiles" class="monet-notice monet-notice--error" role="alert">{{ t('receipts.batch.tooMany', { count: maxFiles }) }}</p>
      <p v-else-if="files.length" role="status">{{ t('receipts.batch.photoCount', { count: files.length }) }}</p>
      <footer class="monet-form__footer">
        <button type="submit" class="monet-button monet-button--primary" :disabled="loading || saving || !files.length || files.length > maxFiles"
          :aria-busy="saving">{{ t('receipts.batch.upload') }}</button>
      </footer>
    </form>

    <section v-if="!jobId && history.length" class="monet-stack">
      <h2>{{ t('receipts.batch.history') }}</h2>
      <ul class="monet-list" role="list">
        <li v-for="batch in history" :key="batch.jobId" class="monet-toolbar batch-history">
          <div>
            <strong class="monet-number">{{ dateFormat.format(new Date(batch.createdAt)) }}</strong>
            <p class="monet-muted">
              {{ batch.status === 'UPLOAD_INCOMPLETE' ? t('historical.incomplete') : batch.total
                ? t('receipts.batch.photoCount', { count: batch.total })
                : t('receipts.batch.awaitingUpload') }}
            </p>
          </div>
          <RouterLink class="monet-button" :to="{ name: 'receipt-batch', params: { jobId: batch.jobId } }">{{ t('historical.openJob') }}</RouterLink>
        </li>
      </ul>
    </section>

    <template v-if="report && !report.draft && !awaitingUpload">
      <p v-if="report.safeToClose" class="monet-notice monet-notice--success" role="status">{{ t('historical.safe') }}</p>
      <p v-if="actionError && !aiDialog && !applyingBalance" class="monet-notice monet-notice--error" role="alert">{{ actionError }}</p>
      <section class="monet-panel monet-stack">
        <p class="monet-number" aria-live="polite">{{ t('receipts.batch.progress', { done: report.total - report.counts.pending, total: report.total }) }}</p>
        <progress class="monet-progress" :value="progress" max="100" :aria-label="t('receipts.batch.title')" />

        <div class="monet-actions">
          <button v-for="option in [
            { key: 'imported', value: 'IMPORTED' }, { key: 'failed', value: 'FAILED' },
            { key: 'duplicates', value: 'DUPLICATE' }, { key: 'notFound', value: 'notFound' },
          ] as const" :key="option.key" type="button" class="monet-button monet-number" :aria-pressed="resultFilter === option.value"
            @click="resultFilter = resultFilter === option.value ? null : option.value">
            {{ t('receipts.batch.counts.' + option.key) }} · {{ report.counts[option.key] }}
          </button>
          <button type="button" class="monet-button monet-number" :aria-pressed="resultFilter === 'unreadable'"
            @click="resultFilter = resultFilter === 'unreadable' ? null : 'unreadable'">{{ t('historical.unreadable') }} · {{ problems }}</button>
          <a v-if="unresolved" href="#batch-decisions" class="monet-button">{{ t('historical.decisions') }} · {{ unresolved }}</a>
        </div>
        <dl class="monet-form__grid batch-counts">
          <div v-for="(count, key) in report.openingDates" :key="key">
            <dt class="monet-muted">{{ t('historical.' + key) }}</dt>
            <dd class="monet-number">{{ count }}</dd>
          </div>
        </dl>
        <p class="monet-number">{{ t('historical.fullyReviewed', { count: report.fullyReviewed }) }}</p>
        <p v-if="report.pause" class="monet-notice monet-notice--warning" role="status">
          {{ t('receipts.batch.pause.' + report.pause.reason, { time: dateFormat.format(new Date(report.pause.resumeAt)) }) }}
        </p>
        <footer class="monet-actions">
          <RouterLink v-if="hasInbox || unresolved" :to="{ name: 'inbox', query: { batch: jobId } }"
            class="monet-button monet-button--primary">{{ t('receipts.batch.openInbox') }}</RouterLink>
          <button v-if="report.status === 'COMPLETED'" type="button" class="monet-button"
            @click="nextImpact = report.affectsBalance ?? true; actionError = ''; applyingBalance = true">{{ t('historical.changeImpact') }}</button>
        </footer>
      </section>

      <section v-if="report.decisions.length" id="batch-decisions" class="monet-stack">
        <header class="monet-toolbar batch-heading">
          <h2>{{ t('historical.decisions') }}</h2>
          <button v-if="report.decisions.some(group => group.suggestion)" type="button" class="monet-button"
            @click="aiPreview = false; actionError = ''; aiDialog = true">{{ t('inbox.acceptByConfidence') }}</button>
        </header>
        <ul class="monet-list batch-groups" role="list">
          <li v-for="group in report.decisions" :key="group.itemId">
            <button type="button" class="monet-button monet-button--quiet batch-group" @click="selectedGroup = group.itemId">
              <strong>{{ group.name }}</strong>
              <small class="monet-muted monet-number">{{ [group.shop, t('historical.coverage', {
                count: group.count, amount: formatMoney(group.amount, 'EUR', locale), percent: Math.round(group.coverage * 100),
              })].filter(Boolean).join(' · ') }}</small>
            </button>
          </li>
        </ul>
      </section>
      <p v-if="!filtered.length" class="monet-notice">{{ t('common.empty') }}</p>
      <ul v-else class="monet-list" role="list">
        <li v-for="item in filtered" :key="item.id" class="monet-stack batch-result">
          <strong>{{ item.fileName }}</strong>
          <div class="monet-actions">
            <span class="monet-status">{{ t('receipts.batch.itemStatus.' + item.status) }}</span>
            <small v-if="item.failureReason" class="monet-muted">{{ failureText(item.failureReason) }}</small>
          </div>
          <div v-if="item.inboxItem?.status === 'OPEN' || ((item.receiptId || item.originalReceiptId) && item.status !== 'QUEUED')" class="monet-actions">
            <RouterLink v-if="item.inboxItem?.status === 'OPEN'" class="monet-button"
              :to="{ name: 'inbox', query: { batch: jobId, ...(item.receiptId ? { receipt: item.receiptId } : { type: 'UNREADABLE_QR' }) } }">
              {{ t('inbox.review') }}
            </RouterLink>
            <RouterLink v-if="(item.receiptId || item.originalReceiptId) && item.status !== 'QUEUED'" class="monet-button"
              :to="{ name: 'receipt', params: { id: item.originalReceiptId ?? item.receiptId } }">{{ t('inbox.viewReceipt') }}</RouterLink>
          </div>
        </li>
      </ul>
    </template>
  </section>

  <ReceiptClassificationPanel v-if="selectedGroup" :key="selectedGroup" :item-id="selectedGroup"
    :remaining="unresolved" @skipped="selectedGroup = null" @saved="classified" />

  <UiDialog v-model="applyingBalance" :title="t('historical.changeImpact')" placement="editor" :busy="saving">
    <form class="monet-form" @submit.prevent="applyImpact">
      <BalanceImpactSelect v-model="nextImpact" :disabled="saving" />
      <p>{{ t(nextImpact ? 'historical.dateRule' : 'historical.recordRule') }}</p>
      <p v-if="actionError" class="monet-notice monet-notice--error" role="alert">{{ actionError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="saving" @click="applyingBalance = false">{{ t('common.cancel') }}</button>
        <button type="submit" class="monet-button monet-button--primary" :disabled="saving" :aria-busy="saving">{{ t('common.save') }}</button>
      </footer>
    </form>
  </UiDialog>

  <UiDialog v-model="aiDialog" :title="t('inbox.acceptByConfidence')" placement="editor" :busy="accepting">
    <form class="monet-form" @submit.prevent="aiPreview ? approveAi() : previewAi()">
      <label class="monet-control">
        <span>{{ t('inbox.minimumConfidence') }}</span>
        <input v-model.number="confidence" class="monet-control__input" type="number" min="0" max="100" step="any"
          :disabled="accepting" @input="aiPreview = false" />
      </label>
      <template v-if="aiPreview">
        <p>{{ t('historical.suggestionCount', { count: aiChoices.length }) }}</p>
        <p class="monet-muted">{{ t('historical.suggestionScope') }}</p>
        <ul v-if="aiChoices.length" class="monet-list" role="list">
          <li v-for="group in aiChoices" :key="group.itemId">
            <strong>{{ group.suggestion?.name }}</strong>
            <p class="monet-muted monet-number">{{ [group.name, group.shop, Math.round((group.suggestion?.confidence ?? 0) * 100) + '%', group.count].filter(Boolean).join(' · ') }}</p>
          </li>
        </ul>
      </template>
      <p v-if="actionError" class="monet-notice monet-notice--error" role="alert">{{ actionError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="accepting" @click="aiDialog = false">{{ t('common.cancel') }}</button>
        <button v-if="!aiPreview" type="submit" class="monet-button monet-button--primary" :disabled="!validConfidence">{{ t('historical.preview') }}</button>
        <button v-else type="submit" class="monet-button monet-button--primary" :disabled="accepting || !aiChoices.length" :aria-busy="accepting">
          {{ t('classification.approve') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>

<style scoped>
.batch-heading, .batch-history { margin: 0; }
.batch-counts dd { margin: 0; font-size: 1.25rem; font-weight: 650; }
.batch-groups > li { padding: 0; }
.batch-group { width: 100%; flex-direction: column; align-items: start; text-align: start; gap: 0.25rem; }
.batch-result { gap: 0.375rem; }
</style>
