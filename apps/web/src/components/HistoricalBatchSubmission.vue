<script setup lang="ts">
import { FolderOpen, Images } from '@lucide/vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { api } from '@/api/client'
import type { Account, LookupStatus, PersonName, ReceiptBatch } from '@/api/types'
import BalanceImpactSelect from '@/components/BalanceImpactSelect.vue'
import { useAuthStore } from '@/stores/auth'
import { devicePreference, rememberOnDevice } from '@/utils/devicePreferences'
import { errorText } from '@/utils/errors'
import { fileProblem } from '@/utils/receipts'
import { newIdempotencyKey } from '@/utils/transactionForm'
import { inboxChanged } from '@/utils/inboxUpdates'

interface Position {
  position: number
  fileName: string
  code?: string
  duplicateOfPosition?: number
  retry?: boolean
}
interface Manifest {
  submissionKey: string
  jobId?: string
  positions: Position[]
  accountId: string | null
  beneficiaryId: string | null
  affectsBalance: boolean
}

const props = defineProps<{ accounts: Account[]; persons: PersonName[]; report?: ReceiptBatch }>()
const emit = defineEmits<{ submitted: [] }>()
const router = useRouter()
const auth = useAuthStore()
const { t } = useI18n()
const key = `monet.receipt.batch.drafts.${auth.user?.id}`
const known = ref(devicePreference<Record<string, Manifest>>(key, {}))
const manifest = ref<Manifest | null>(props.report?.draft ? known.value[props.report.draft.submissionKey] ?? null : null)
const pendingStart = computed(() => !props.report && Object.values(known.value).find((entry) => !entry.jobId))
const remembered = devicePreference<{ account: string | null; beneficiary: string | null }>(
  `monet.receipt.payment.${auth.user?.id}`, { account: null, beneficiary: null },
)
const restored = ref(false)
const selected = ref<Position[]>(manifest.value?.positions ?? [])
const retryPhotos = new Map<number, File>()
const fileInput = ref<HTMLInputElement | null>(null)
const folderInput = ref<HTMLInputElement | null>(null)
const retryInput = ref<HTMLInputElement | null>(null)
const accountId = ref<string | null>(props.report?.draft?.accountId ?? null)
const beneficiaryId = ref<string | null>(props.report?.draft?.beneficiaryId ?? null)
const affectsBalance = ref(props.report?.affectsBalance ?? true)
const reading = ref(false)
const reviewed = ref(0)
const readingTotal = ref(0)
const saving = ref(false)
const error = ref('')
const saved = ref(props.report?.draft?.savedPositions.length ?? 0)
const savedPositions = new Set(props.report?.draft?.savedPositions ?? [])
const lookup = ref<(LookupStatus & { existing: string[] }) | null>(null)
let active = true
let worker: Worker | null = null
let wake: WakeLockSentinel | undefined

const expected = computed(() => props.report?.total ?? selected.value.length)
const unreadable = computed(() => selected.value.filter((row) => !row.code && !row.duplicateOfPosition))
const uniqueCodes = computed(() => selected.value.flatMap((row) => row.code ? [row.code] : []))
const existing = computed(() => lookup.value?.existing.length ?? 0)
const newCodes = computed(() => Math.max(0, uniqueCodes.value.length - existing.value))
const remaining = computed(() => lookup.value ? Math.max(0, lookup.value.dailyCap - lookup.value.usedToday) : 0)
const estimatedDays = computed(() => !lookup.value || !newCodes.value ? 0 :
  1 + Math.ceil(Math.max(0, newCodes.value - remaining.value) / lookup.value.dailyCap))
const ready = computed(() => !reading.value && !saving.value && selected.value.length > 0 && (Boolean(manifest.value) || Boolean(lookup.value)) &&
  selected.value.length === expected.value)

watch(() => props.accounts, () => {
  if (restored.value || props.report || manifest.value || !props.accounts.length) return
  restored.value = true
  accountId.value = props.accounts.find(({ id }) => id === remembered.account)?.id ?? null
}, { immediate: true })
watch(() => props.persons, () => {
  if (!props.report && !manifest.value && beneficiaryId.value === null) beneficiaryId.value = props.persons.find(({ id }) => id === remembered.beneficiary)?.id ?? null
}, { immediate: true })
watch(accountId, (id) => {
  if (!manifest.value && !props.report) affectsBalance.value = props.accounts.find((account) => account.id === id)?.defaultAffectsBalance ?? true
})

function saveLocal(next: Manifest): void {
  known.value = { ...known.value, [next.submissionKey]: next }
  rememberOnDevice(key, known.value)
}

function removeLocal(submissionKey: string): void {
  delete known.value[submissionKey]
  rememberOnDevice(key, known.value)
}

async function inspect(): Promise<void> {
  lookup.value = await api<LookupStatus & { existing: string[] }>('POST', '/receipts/batch/inspect', { codes: uniqueCodes.value })
}

function detect(file: File, decoder: Worker): Promise<string | null> {
  return new Promise((resolve) => {
    decoder.onmessage = (event: MessageEvent<{ ok: true; uid: string } | { ok: false } | string | null>) => {
      const data = event.data
      if (typeof data === 'string') resolve(data)
      else if (data && typeof data === 'object' && 'ok' in data) resolve(data.ok ? data.uid : null)
      else resolve(null)
    }
    decoder.onerror = () => resolve(null)
    decoder.postMessage(file)
  })
}

async function read(files: File[]): Promise<void> {
  if (!files.length || reading.value || saving.value || manifest.value) return
  if (files.length > 2000 || (props.report && files.length !== props.report.total)) {
    error.value = t(props.report ? 'historical.sameSelection' : 'receipts.batch.tooMany', { count: props.report?.total ?? 2000 })
    return
  }
  error.value = ''
  lookup.value = null
  selected.value = []
  retryPhotos.clear()
  reviewed.value = 0
  readingTotal.value = files.length
  reading.value = true
  try {
    if (navigator.wakeLock) wake = await navigator.wakeLock.request('screen').catch(() => undefined)
    if (!active) return
    worker = new Worker(new URL('../utils/receiptPhoto.worker.ts', import.meta.url), { type: 'module' })
    const positions: Position[] = []
    const seen = new Map<string, number>()
    for (const [i, file] of files.entries()) {
      const position = i + 1
      const code = !fileProblem(file) ? await detect(file, worker) : null
      if (!active) return
      const prior = code ? seen.get(code) : undefined
      const row: Position = { position, fileName: file.name.slice(0, 255) }
      if (prior) row.duplicateOfPosition = prior
      else if (code) {
        row.code = code
        seen.set(code, position)
      } else if (!fileProblem(file)) retryPhotos.set(position, file)
      positions.push(row)
      reviewed.value++
    }
    selected.value = positions
    await inspect()
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    worker?.terminate()
    worker = null
    if (wake) await wake.release().catch(() => undefined)
    wake = undefined
    reading.value = false
  }
}

function fromInput(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  void read(files)
}

async function drop(event: DragEvent): Promise<void> {
  const transfer = event.dataTransfer
  if (!transfer || manifest.value || reading.value) return
  const roots = Array.from(transfer.items).flatMap((item) => {
    const entry = item.webkitGetAsEntry?.()
    return entry ? [entry] : []
  })
  if (!roots.some((entry) => entry.isDirectory)) {
    await read(Array.from(transfer.files))
    return
  }
  const files: File[] = []
  async function visit(entry: FileSystemEntry): Promise<void> {
    if (files.length > 2000) return
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
      if (!fileProblem(file)) files.push(file)
      return
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    for (;;) {
      const group = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      if (!group.length || files.length > 2000) break
      for (const child of group) await visit(child)
    }
  }
  try {
    for (const node of roots) await visit(node)
    await read(files)
  } catch (e) {
    error.value = errorText(e, t)
  }
}

function reselect(event: Event): void {
  const input = event.target as HTMLInputElement
  for (const file of Array.from(input.files ?? [])) {
    const matching = unreadable.value.find((row) => row.retry && row.fileName === file.name.slice(0, 255) &&
      !savedPositions.has(row.position) && !retryPhotos.has(row.position))
    if (matching && !fileProblem(file)) retryPhotos.set(matching.position, file)
  }
  input.value = ''
  error.value = ''
}

function submissionKey() {
  if (props.report?.draft?.submissionKey) return props.report.draft.submissionKey
  const hex = newIdempotencyKey()
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`
}

function restoreDraft(entry: Manifest): void {
  manifest.value = entry
  selected.value = entry.positions
}

async function submit(): Promise<void> {
  if (!ready.value) return
  const payment = props.report?.draft
  const draft = manifest.value ?? {
    submissionKey: submissionKey(), positions: selected.value,
    jobId: props.report?.jobId,
    accountId: payment ? payment.accountId : accountId.value,
    beneficiaryId: payment ? payment.beneficiaryId : beneficiaryId.value,
    affectsBalance: props.report?.affectsBalance ?? affectsBalance.value,
  }
  manifest.value = draft
  saveLocal(draft)
  saving.value = true
  error.value = ''
  try {
    let jobId = draft.jobId
    if (!jobId) {
      const result = await api<{ jobId: string; safeToClose: boolean }>('POST', '/receipts/batch/drafts', {
        submissionKey: draft.submissionKey, expectedCount: draft.positions.length,
        accountId: draft.accountId, beneficiaryId: draft.beneficiaryId, affectsBalance: draft.affectsBalance,
      })
      jobId = result.jobId
      draft.jobId = jobId
      saveLocal(draft)
    }
    const path = `/receipts/batch/${jobId}`
    const latest = await api<ReceiptBatch>('GET', path)
    latest.draft?.savedPositions.forEach((position) => savedPositions.add(position))
    saved.value = savedPositions.size
    if (!latest.safeToClose) {
      const pending = draft.positions.filter(({ position, retry }) => !retry && !savedPositions.has(position))
      for (let offset = 0; offset < pending.length && active; offset += 75) {
        const chunk = pending.slice(offset, offset + 75)
        await api('PUT', `${path}/positions`, { positions: chunk.map(({ position, fileName, code, duplicateOfPosition }) => ({
          position, fileName, code, duplicateOfPosition,
        })) })
        for (const row of chunk) savedPositions.add(row.position)
        saved.value = savedPositions.size
      }
      const retries = draft.positions.filter((row) => row.retry && !savedPositions.has(row.position))
      for (const row of retries) {
        if (!active) return
        const file = retryPhotos.get(row.position)
        if (!file) {
          error.value = t('historical.selectRetryPhotos')
          return
        }
        const body = new FormData()
        body.append('images', file)
        await api('POST', `/receipts/batch?jobId=${jobId}&position=${row.position}`, body)
        retryPhotos.delete(row.position)
        savedPositions.add(row.position)
        saved.value = savedPositions.size
      }
      if (!active) return
      await api('POST', `${path}/finalize`)
    }
    removeLocal(draft.submissionKey)
    retryPhotos.clear()
    inboxChanged()
    if (!active) return
    if (props.report) emit('submitted')
    else await router.push({ name: 'receipt-batch', params: { jobId } })
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  if (props.report?.draft) saved.value = props.report.draft.savedPositions.length
})
onBeforeUnmount(() => {
  active = false
  // Finishing the current decode lets its message handler release the file reference.
  if (!reading.value) worker?.terminate()
  void wake?.release().catch(() => undefined)
  retryPhotos.clear()
})
</script>

<template>
  <section class="monet-panel" @dragover.prevent @drop.prevent="drop">
    <form class="monet-form" @submit.prevent="submit">
      <p v-if="report || manifest" class="monet-notice monet-notice--warning" role="status">{{ t('historical.incomplete') }}</p>
      <input ref="fileInput" type="file" accept="image/*,.heic,.heif" multiple hidden @change="fromInput" />
      <input ref="folderInput" type="file" webkitdirectory multiple hidden @change="fromInput" />
      <input ref="retryInput" type="file" accept="image/*,.heic,.heif" multiple hidden @change="reselect" />

      <div v-if="!manifest" class="monet-actions">
        <button type="button" class="monet-button monet-button--primary" :disabled="reading" @click="fileInput?.click()">
          <Images :size="18" aria-hidden="true" />{{ t('receipts.batch.photos') }}
        </button>
        <button type="button" class="monet-button" :disabled="reading" @click="folderInput?.click()">
          <FolderOpen :size="18" aria-hidden="true" />{{ t('historical.folder') }}
        </button>
        <button v-if="pendingStart" type="button" class="monet-button" @click="restoreDraft(pendingStart)">{{ t('historical.resume') }}</button>
      </div>

      <div v-if="reading" class="monet-stack" role="status">
        <p class="monet-number">{{ t('historical.reading', { done: reviewed, total: readingTotal }) }}</p>
        <progress class="monet-progress" :value="reviewed" :max="readingTotal" :aria-label="t('receipts.batch.photos')" />
      </div>
      <div v-if="selected.length && !reading" class="monet-stack">
        <p v-if="lookup" class="monet-number">
          {{ t('historical.summary', { codes: newCodes, known: existing,
            duplicates: selected.length - unreadable.length - uniqueCodes.length, unreadable: unreadable.length }) }}
        </p>
        <p v-if="lookup && estimatedDays" class="monet-muted">
          {{ t('historical.estimate', { days: estimatedDays, cap: lookup.dailyCap, remaining }) }}
        </p>
        <details v-if="unreadable.length" class="monet-panel">
          <summary>{{ t('historical.unreadable') }}</summary>
          <label v-for="row in unreadable" :key="row.position" class="monet-check">
            <input v-model="row.retry" type="checkbox" :disabled="Boolean(manifest) || !retryPhotos.has(row.position)" />{{ row.fileName }}
          </label>
        </details>
        <div v-if="manifest && unreadable.some(row => row.retry)">
          <button type="button" class="monet-button" :disabled="saving" @click="retryInput?.click()">{{ t('historical.selectRetryPhotos') }}</button>
        </div>
        <template v-if="!report && !manifest">
          <div class="monet-form__grid">
            <UiPicker v-model="accountId" :label="t('inbox.account')" :placeholder="t('capture.assignLater')" clearable
              :items="accounts.map(({ name, id }) => ({ title: name, value: id }))" />
            <UiPicker v-model="beneficiaryId" :label="t('inbox.beneficiary')" :placeholder="t('common.household')" clearable
              :items="persons.map(({ name, id }) => ({ title: name, value: id }))" />
            <BalanceImpactSelect v-model="affectsBalance" />
          </div>
          <p class="monet-muted">{{ t(affectsBalance ? 'historical.dateRule' : 'historical.recordRule') }}</p>
        </template>
      </div>

      <div v-if="saving || saved" class="monet-stack monet-number" role="status">
        {{ t('historical.saved', { done: saved, total: expected }) }}
        <progress class="monet-progress" :value="saved" :max="expected || 1" :aria-label="t('receipts.batch.title')" />
      </div>
      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

      <footer v-if="selected.length && !reading" class="monet-form__footer">
        <RouterLink v-if="manifest?.jobId && !report && !saving" :to="{ name: 'receipt-batch', params: { jobId: manifest.jobId } }"
          class="monet-button">{{ t('historical.openJob') }}</RouterLink>
        <button type="submit" class="monet-button monet-button--primary" :disabled="!ready || saving" :aria-busy="saving">
          {{ manifest || report ? t('historical.resume') : t('historical.confirm', { count: selected.length }) }}
        </button>
      </footer>
    </form>
  </section>
</template>
