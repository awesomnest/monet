<script setup lang="ts">
import { BookmarkPlus, Camera, CircleAlert, CircleCheck, CircleHelp, Clock, CloudOff, Copy, ImageUp, QrCode, RefreshCw, Trash2, X } from '@lucide/vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { listPaymentInstruments, type PaymentInstrument } from '@/api/paymentInstruments'
import { isReceiptAccount, type Account, type CapturePreset, type PersonName } from '@/api/types'
import { useAuthStore } from '@/stores/auth'
import { useOutboxStore } from '@/stores/outbox'
import { useReceiptUpload, type PhotoDecodeAlert } from '@/composables/useReceiptUpload'
import {
  readCaptureMetadata,
  saveCaptureMetadata,
  type CachedCaptureAccount,
  type CachedCaptureCard,
} from '@/utils/captureCache'
import { toReceiptId, type UploadOutcome } from '@/utils/receipts'
import { consumeSharedReceipt } from '@/utils/shareTarget'
import { devicePreference, rememberOnDevice } from '@/utils/devicePreferences'
import { errorText } from '@/utils/errors'
import BalanceImpactSelect from '@/components/BalanceImpactSelect.vue'
import ReceiptCaptureResult from '@/components/ReceiptCaptureResult.vue'
import QrScanner from '@/components/QrScanner.vue'

/** Shared by the import dialog of adults and the upload screen of a CHILD (EPIC-004, "CHILD uploads"). */
const props = defineProps<{ camera?: boolean; shared?: boolean; shoppingListId?: string | null }>()
const emit = defineEmits<{ sharedConsumed: [] }>()
const { t } = useI18n()
const auth = useAuthStore()
const outbox = useOutboxStore()
const isChild = computed(() => auth.user?.role === 'CHILD')

const accounts = ref<CachedCaptureAccount[]>([])
const fullAccounts = ref<Account[]>([])
const cards = ref<CachedCaptureCard[]>([])
const persons = ref<PersonName[]>([])
const affectsBalance = ref(true)
const accountId = ref<string | null>(null)
const paymentInstrumentId = ref<string | null>(null)
const payerPersonId = ref<string | null>(null)
const beneficiaryId = ref<string | null>(null)
const loadError = ref('')
const usingCachedMetadata = ref(false)
const loaded = ref(false)

const scanning = ref(false)
const pendingCode = ref<{ uid: string; label: string } | null>(null)
const presets = ref<CapturePreset[]>([])
const manual = ref('')
const manualTouched = ref(false)
const manualOpen = ref(false)
const manualForm = ref<HTMLFormElement | null>(null)
const scanButton = ref<HTMLButtonElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const cameraPhotoInput = ref<HTMLInputElement | null>(null)

const {
  entries,
  decoding,
  photoAlert,
  notice,
  addFiles,
  addCode,
  retry,
  removePending,
  clearFinished,
  dismissPhotoAlert,
} = useReceiptUpload(() => ({
  accountId: accountId.value,
  paymentInstrumentId: paymentInstrumentId.value,
  payerPersonId: payerPersonId.value,
  beneficiaryId: beneficiaryId.value,
  shoppingListId: props.shoppingListId ?? null,
  child: isChild.value,
  affectsBalance: affectsBalance.value,
}))

const accountCards = computed(() =>
  cards.value
    .filter((card) => card.accountId === accountId.value)
    .map((card) => ({ value: card.id, title: card.label })),
)
const manualInvalid = computed(() => manualTouched.value && manual.value.trim() !== '' && toReceiptId(manual.value) === null)
const canSend = computed(() => loaded.value)
const hasFinished = computed(() => entries.value.some((entry) => !entry.queued))
const paymentKey = computed(() => `monet.receipt.payment.${auth.user?.id}`)
const presetsKey = computed(() => `monet.capture.presets.${auth.user?.id}`)

function loadPresets(): void {
  const saved = devicePreference<CapturePreset[]>(presetsKey.value, [])
  presets.value = Array.isArray(saved)
    ? saved.filter((entry) => entry && typeof entry.id === 'string' && typeof entry.label === 'string').slice(0, 4)
    : []
}

function saveCurrentPreset(): void {
  const cardLabel = paymentInstrumentId.value ? cards.value.find((c) => c.id === paymentInstrumentId.value)?.label : null
  const accountLabel = accountId.value ? accounts.value.find((a) => a.id === accountId.value)?.name : t('capture.assignLater')
  const payerLabel = payerPersonId.value ? persons.value.find((p) => p.id === payerPersonId.value)?.name : null
  const beneficiaryLabel = beneficiaryId.value ? persons.value.find((p) => p.id === beneficiaryId.value)?.name : t('common.household')
  const parts = isChild.value
    ? [beneficiaryLabel]
    : [cardLabel ?? accountLabel, payerLabel, beneficiaryLabel]
  const label = parts.filter(Boolean).join(' · ')
  const entry: CapturePreset = {
    id: `${Date.now()}`,
    label,
    accountId: isChild.value ? null : accountId.value,
    paymentInstrumentId: isChild.value ? null : paymentInstrumentId.value,
    payerPersonId: isChild.value ? null : payerPersonId.value,
    beneficiaryId: beneficiaryId.value,
    affectsBalance: isChild.value ? true : affectsBalance.value,
  }
  const deduped = presets.value.filter(
    (item) =>
      !(
        item.accountId === entry.accountId &&
        item.paymentInstrumentId === entry.paymentInstrumentId &&
        item.payerPersonId === entry.payerPersonId &&
        item.beneficiaryId === entry.beneficiaryId &&
        item.affectsBalance === entry.affectsBalance
      ),
  )
  presets.value = [entry, ...deduped].slice(0, 4)
  rememberOnDevice(presetsKey.value, presets.value)
}

function removePreset(id: string): void {
  presets.value = presets.value.filter((entry) => entry.id !== id)
  rememberOnDevice(presetsKey.value, presets.value)
}

function isPresetActive(preset: CapturePreset): boolean {
  return (
    (isChild.value || (
      accountId.value === preset.accountId &&
      paymentInstrumentId.value === preset.paymentInstrumentId &&
      payerPersonId.value === preset.payerPersonId &&
      affectsBalance.value === preset.affectsBalance
    )) &&
    beneficiaryId.value === preset.beneficiaryId
  )
}

function applyPreset(preset: CapturePreset): void {
  if (!isChild.value) {
    const validAccount = preset.accountId ? accounts.value.find((a) => a.id === preset.accountId)?.id ?? null : null
    accountId.value = validAccount
    paymentInstrumentId.value =
      validAccount && preset.paymentInstrumentId
        ? cards.value.find((c) => c.id === preset.paymentInstrumentId && c.accountId === validAccount)?.id ?? null
        : null
    payerPersonId.value = preset.payerPersonId
      ? persons.value.find((p) => p.id === preset.payerPersonId)?.id ?? null
      : null
    affectsBalance.value = preset.affectsBalance
  }
  beneficiaryId.value = preset.beneficiaryId
    ? persons.value.find((p) => p.id === preset.beneficiaryId)?.id ?? null
    : null
}

function selectCard(card: CachedCaptureCard): void {
  accountId.value = card.accountId
  paymentInstrumentId.value = card.id
  if (card.holderPersonIds.length === 1) {
    payerPersonId.value = card.holderPersonIds[0] ?? null
  }
}

function selectAccountChip(id: string | null): void {
  accountId.value = id
  paymentInstrumentId.value = null
}

function restorePaymentDefaults(): void {
  const saved = devicePreference<{ account: string | null; card?: string | null; payer?: string | null; beneficiary: string | null }>(
    paymentKey.value,
    { account: null, card: null, payer: null, beneficiary: null },
  )
  accountId.value = accounts.value.find(({ id }) => id === saved.account)?.id ?? null
  paymentInstrumentId.value = cards.value.find((card) => card.id === saved.card && card.accountId === accountId.value)?.id ?? null
  payerPersonId.value = persons.value.find(({ id }) => id === saved.payer)?.id ?? null
  beneficiaryId.value = persons.value.find(({ id }) => id === saved.beneficiary)?.id ?? null
  loadPresets()
}

function hydrateFromCache(): boolean {
  const userId = auth.user?.id
  if (!userId) return false
  const cached = readCaptureMetadata(userId)
  if (!cached) return false
  persons.value = cached.persons
  accounts.value = isChild.value ? [] : cached.accounts
  cards.value = isChild.value ? [] : cached.cards
  restorePaymentDefaults()
  return true
}

watch(accountId, (id) => {
  affectsBalance.value = accounts.value.find((account) => account.id === id)?.defaultAffectsBalance ?? true
  if (paymentInstrumentId.value && !cards.value.some((card) => card.id === paymentInstrumentId.value && card.accountId === id)) {
    paymentInstrumentId.value = null
  }
}, { flush: 'sync' })

watch(paymentInstrumentId, (id) => {
  const card = cards.value.find((item) => item.id === id)
  if (card && card.holderPersonIds.length === 1 && !payerPersonId.value) {
    payerPersonId.value = card.holderPersonIds[0] ?? null
  }
})

watch([accountId, paymentInstrumentId, payerPersonId, beneficiaryId], () => {
  if (loaded.value && !loadError.value) {
    rememberOnDevice(paymentKey.value, {
      account: accountId.value,
      card: paymentInstrumentId.value,
      payer: payerPersonId.value,
      beneficiary: beneficiaryId.value,
    })
  }
})

watch(() => props.camera, (camera) => {
  if (camera && loaded.value) {
    pendingCode.value = null
    scanning.value = true
  }
})

watch(() => props.shared, (shared) => {
  if (!shared) {
    sharedHandled = false
    return
  }
  if (loaded.value) void handleSharedPayload()
})

watch(() => auth.offlineMode, (offline, wasOffline) => {
  if (wasOffline && !offline) void load()
})

async function load(): Promise<void> {
  loadError.value = ''
  const hadCache = hydrateFromCache()
  if (auth.offlineMode || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    usingCachedMetadata.value = hadCache
    loaded.value = true
    if (props.camera) scanning.value = true
    if (props.shared) void handleSharedPayload()
    return
  }
  try {
    const [p, a, c] = await Promise.all([
      api<PersonName[]>('GET', '/persons/names'),
      isChild.value ? Promise.resolve([] as Account[]) : api<Account[]>('GET', '/accounts?minimumAccess=WRITE'),
      isChild.value ? Promise.resolve([] as PaymentInstrument[]) : listPaymentInstruments({ minimumAccess: 'WRITE' }),
    ])
    const receiptAccounts = a.filter(isReceiptAccount)
    fullAccounts.value = receiptAccounts
    persons.value = p
    accounts.value = receiptAccounts.map(({ id, name, defaultAffectsBalance }) => ({
      id,
      name,
      defaultAffectsBalance: defaultAffectsBalance ?? true,
    }))
    cards.value = c
      .filter((card) => !card.archivedAt)
      .map(({ id, accountId: accId, label, holderPersonIds }) => ({ id, accountId: accId, label, holderPersonIds }))
    usingCachedMetadata.value = false
    if (auth.user?.id) {
      saveCaptureMetadata(auth.user.id, isChild.value, { accounts: receiptAccounts, cards: c, persons: p })
    }
    restorePaymentDefaults()
  } catch (e) {
    if (hadCache) {
      usingCachedMetadata.value = true
    } else {
      loadError.value = errorText(e, t)
    }
  } finally {
    loaded.value = true
    if (props.camera) scanning.value = true
    if (props.shared) void handleSharedPayload()
  }
}

let sharedHandled = false
async function handleSharedPayload(): Promise<void> {
  if (sharedHandled) return
  sharedHandled = true
  try {
    const payload = await consumeSharedReceipt()
    if (payload.files.length > 0) {
      addFiles(payload.files)
    } else if (payload.text) {
      if (!addCode(payload.text)) {
        manual.value = payload.text
        manualOpen.value = true
      }
    }
  } finally {
    emit('sharedConsumed')
  }
}

function onFiles(event: Event): void {
  const input = event.target as HTMLInputElement
  addFiles(Array.from(input.files ?? []))
  input.value = '' // The same photo can be chosen again.
}

function onScanned(uid: string): void {
  scanning.value = false
  pendingCode.value = { uid, label: toReceiptId(uid) ?? uid }
}

function confirmPendingScan(scanNext: boolean): void {
  const current = pendingCode.value
  if (!current) return
  addCode(current.uid)
  pendingCode.value = null
  if (scanNext) {
    scanning.value = true
  }
}

function discardPendingScan(): void {
  pendingCode.value = null
}

function onOpenScannerEvent(): void {
  if (!loaded.value) return
  pendingCode.value = null
  scanning.value = true
}

function onTakePhotoFromScanner(): void {
  scanning.value = false
  cameraPhotoInput.value?.click()
}

function sendManual(): void {
  manualTouched.value = true
  if (addCode(manual.value)) {
    manual.value = ''
    manualTouched.value = false
  }
}

async function showManual(): Promise<void> {
  manualOpen.value = true
  await nextTick()
  manualForm.value?.querySelector('input')?.focus()
}

function closeScanner(): void {
  scanning.value = false
  scanButton.value?.focus()
}

function photoAlertMessage(alert: PhotoDecodeAlert): string {
  if (alert.reason === 'NOT_A_RECEIPT_QR') return t('capture.photoErrorNotReceipt', { file: alert.fileName })
  if (alert.reason === 'PAYLOAD_TOO_LARGE') return errorText({ code: 'PAYLOAD_TOO_LARGE' }, t)
  if (alert.reason === 'UNSUPPORTED_IMAGE_TYPE' || alert.reason === 'IMAGE_UNREADABLE') {
    return t('capture.photoErrorUnsupported', { file: alert.fileName })
  }
  return t('capture.photoErrorUnreadable', { file: alert.fileName })
}

const indicators = {
  done: { icon: CircleCheck, tone: 'monet-status--success' },
  review: { icon: CircleCheck, tone: 'monet-status--warning' },
  duplicate: { icon: Copy, tone: 'monet-status--warning' },
  unreadable: { icon: CircleHelp, tone: 'monet-status--warning' },
  retry: { icon: Clock, tone: 'monet-status--warning' },
  error: { icon: CircleAlert, tone: 'monet-status--error' },
} satisfies Record<UploadOutcome, { icon: typeof Clock; tone: string }>

function outcomeText(outcome: UploadOutcome, code: string | null): string {
  if (code === 'network') return t('capture.unsent')
  if (outcome === 'error' && code) return errorText({ code }, t)
  if (isChild.value && (outcome === 'done' || outcome === 'review')) return t(`receipts.upload.outcomeChild.${outcome}`)
  const base = t(`receipts.upload.outcome.${outcome}`)
  return outcome === 'unreadable' && code ? `${base} ${errorText({ code }, t)}` : base
}

onMounted(() => {
  window.addEventListener('monet:open-scanner', onOpenScannerEvent)
  void outbox.load(auth.user?.id ?? null)
  void load()
})

onBeforeUnmount(() => {
  window.removeEventListener('monet:open-scanner', onOpenScannerEvent)
})
</script>

<template>
  <div class="monet-stack">
    <div v-if="loadError" class="monet-notice monet-notice--error" role="alert">
      {{ loadError }}
      <button type="button" class="monet-button" @click="load">{{ t('common.reload') }}</button>
    </div>

    <p v-if="usingCachedMetadata" class="monet-muted" role="status">{{ t('capture.offlineMetadataNote') }}</p>

    <section v-if="pendingCode" class="monet-panel monet-stack scan-followup" aria-live="polite">
      <header class="monet-toolbar capture-queue-heading">
        <div>
          <h2>{{ t('capture.followUpTitle') }}</h2>
          <p class="monet-muted monet-number">{{ pendingCode.label }}</p>
        </div>
        <button type="button" class="monet-icon-button monet-button--quiet" :aria-label="t('capture.discardScan')" @click="discardPendingScan">
          <X :size="18" aria-hidden="true" />
        </button>
      </header>

      <div v-if="presets.length" class="monet-stack">
        <strong class="followup-label">{{ t('capture.presetsTitle') }}</strong>
        <div class="capture-chips">
          <div v-for="preset in presets" :key="preset.id" class="preset-pill">
            <button
              type="button"
              class="monet-button capture-chip"
              :class="{ 'capture-chip--active': isPresetActive(preset) }"
              :aria-pressed="isPresetActive(preset)"
              @click="applyPreset(preset)"
            >
              {{ preset.label }}
            </button>
            <button
              type="button"
              class="monet-icon-button monet-button--quiet preset-remove"
              :aria-label="t('capture.removePreset', { name: preset.label })"
              @click="removePreset(preset.id)"
            >
              <X :size="14" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div v-if="!isChild" class="monet-stack">
        <strong class="followup-label">{{ t('capture.howPaid') }}</strong>
        <div class="capture-chips">
          <button
            v-for="card in cards"
            :key="card.id"
            type="button"
            class="monet-button capture-chip"
            :class="{ 'capture-chip--active': paymentInstrumentId === card.id }"
            :aria-pressed="paymentInstrumentId === card.id"
            @click="selectCard(card)"
          >
            {{ card.label }}
          </button>
          <button
            v-for="acc in accounts"
            :key="acc.id"
            type="button"
            class="monet-button capture-chip"
            :class="{ 'capture-chip--active': accountId === acc.id && !paymentInstrumentId }"
            :aria-pressed="accountId === acc.id && !paymentInstrumentId"
            @click="selectAccountChip(acc.id)"
          >
            {{ acc.name }}
          </button>
          <button
            type="button"
            class="monet-button capture-chip"
            :class="{ 'capture-chip--active': accountId === null }"
            :aria-pressed="accountId === null"
            @click="selectAccountChip(null)"
          >
            {{ t('capture.assignLater') }}
          </button>
        </div>
        <div v-if="persons.length" class="capture-chips">
          <button
            type="button"
            class="monet-button capture-chip"
            :class="{ 'capture-chip--active': payerPersonId === null }"
            :aria-pressed="payerPersonId === null"
            @click="payerPersonId = null"
          >
            {{ t('paymentInstruments.unknownPayer') }}
          </button>
          <button
            v-for="person in persons"
            :key="person.id"
            type="button"
            class="monet-button capture-chip"
            :class="{ 'capture-chip--active': payerPersonId === person.id }"
            :aria-pressed="payerPersonId === person.id"
            @click="payerPersonId = person.id"
          >
            {{ person.name }}
          </button>
        </div>
        <BalanceImpactSelect v-model="affectsBalance" />
      </div>

      <div class="monet-stack">
        <strong class="followup-label">{{ t('capture.whoFor') }}</strong>
        <div class="capture-chips">
          <button
            type="button"
            class="monet-button capture-chip"
            :class="{ 'capture-chip--active': beneficiaryId === null }"
            :aria-pressed="beneficiaryId === null"
            @click="beneficiaryId = null"
          >
            {{ t('common.household') }}
          </button>
          <button
            v-for="person in persons"
            :key="person.id"
            type="button"
            class="monet-button capture-chip"
            :class="{ 'capture-chip--active': beneficiaryId === person.id }"
            :aria-pressed="beneficiaryId === person.id"
            @click="beneficiaryId = person.id"
          >
            {{ person.name }}
          </button>
        </div>
      </div>

      <div class="monet-actions">
        <button type="button" class="monet-button monet-button--primary" @click="confirmPendingScan(false)">
          {{ t('capture.saveAndDone') }}
        </button>
        <button type="button" class="monet-button" @click="confirmPendingScan(true)">
          {{ t('capture.saveAndScanNext') }}
        </button>
        <button type="button" class="monet-button monet-button--quiet" @click="saveCurrentPreset">
          <BookmarkPlus :size="16" aria-hidden="true" />{{ t('capture.savePreset') }}
        </button>
      </div>
    </section>

    <div class="monet-actions">
      <button ref="scanButton" type="button" class="monet-button monet-button--primary" :disabled="!canSend"
        :aria-expanded="scanning" @click="scanning = true">
        <QrCode :size="18" aria-hidden="true" />{{ t('receipts.upload.scan') }}
      </button>
      <button type="button" class="monet-button" :disabled="!canSend" @click="cameraPhotoInput?.click()">
        <Camera :size="18" aria-hidden="true" />{{ t('capture.takePhoto') }}
      </button>
      <button type="button" class="monet-button" :disabled="!canSend" @click="fileInput?.click()">
        <ImageUp :size="18" aria-hidden="true" />{{ t('receipts.upload.choose') }}
      </button>
      <input ref="cameraPhotoInput" type="file" accept="image/*" capture="environment" hidden @change="onFiles" />
      <input ref="fileInput" type="file" accept="image/jpeg,image/png,image/heic,image/heif,.jpg,.jpeg,.png,.heic,.heif"
        multiple hidden @change="onFiles" />
    </div>

    <div v-if="!pendingCode && presets.length" class="monet-panel monet-stack">
      <strong class="followup-label">{{ t('capture.presetsTitle') }}</strong>
      <div class="capture-chips">
        <div v-for="preset in presets" :key="preset.id" class="preset-pill">
          <button
            type="button"
            class="monet-button capture-chip"
            :class="{ 'capture-chip--active': isPresetActive(preset) }"
            :aria-pressed="isPresetActive(preset)"
            @click="applyPreset(preset)"
          >
            {{ preset.label }}
          </button>
          <button
            type="button"
            class="monet-icon-button monet-button--quiet preset-remove"
            :aria-label="t('capture.removePreset', { name: preset.label })"
            @click="removePreset(preset.id)"
          >
            <X :size="14" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>

    <div v-if="!pendingCode" class="monet-form__grid monet-panel">
      <UiPicker v-if="!isChild" v-model="accountId" :label="t('receipts.upload.account')"
        :items="accounts.map(({ id, name }) => ({ value: id, title: name }))" :placeholder="t('capture.assignLater')" clearable />
      <UiPicker v-if="!isChild && accountCards.length" v-model="paymentInstrumentId" :label="t('paymentInstruments.card')"
        :items="accountCards" :placeholder="t('paymentInstruments.directAccount')" clearable />
      <UiPicker v-if="!isChild" v-model="payerPersonId" :label="t('paymentInstruments.payer') + ' (' + t('common.optional') + ')'"
        :items="persons.map(({ id, name }) => ({ value: id, title: name }))" :placeholder="t('paymentInstruments.unknownPayer')" clearable />
      <UiPicker v-model="beneficiaryId" :label="t('receipts.upload.beneficiary') + ' (' + t('common.optional') + ')'"
        :items="persons.map(({ id, name }) => ({ value: id, title: name }))" :placeholder="t('common.household')" clearable />
      <BalanceImpactSelect v-if="!isChild" v-model="affectsBalance" />
      <button type="button" class="monet-button monet-button--quiet" :disabled="!canSend" @click="saveCurrentPreset">
        <BookmarkPlus :size="16" aria-hidden="true" />{{ t('capture.savePreset') }}
      </button>
    </div>

    <p v-if="decoding > 0" class="monet-muted" role="status">{{ t('receipts.upload.working') }}</p>

    <div v-if="photoAlert" class="monet-notice monet-notice--error monet-stack" role="alert">
      <p class="photo-alert-text">{{ photoAlertMessage(photoAlert) }}</p>
      <div class="monet-actions">
        <button type="button" class="monet-button monet-button--primary" @click="cameraPhotoInput?.click()">
          <Camera :size="16" aria-hidden="true" />{{ t('capture.takePhotoAgain') }}
        </button>
        <button type="button" class="monet-button" @click="showManual">{{ t('receipts.upload.manualTitle') }}</button>
        <button type="button" class="monet-button monet-button--quiet" @click="dismissPhotoAlert">{{ t('common.close') }}</button>
      </div>
    </div>

    <p v-if="notice === 'alreadyQueued'" class="monet-notice monet-notice--warning" role="status">
      {{ t('capture.alreadyQueued') }}
    </p>

    <QrScanner v-if="scanning" @code="onScanned" @close="closeScanner" @take-photo="onTakePhotoFromScanner" />

    <div class="monet-panel monet-stack">
      <button type="button" class="monet-button" :aria-expanded="manualOpen"
        @click="manualOpen ? (manualOpen = false) : showManual()">{{ t('receipts.upload.manualTitle') }}</button>
      <form v-if="manualOpen" ref="manualForm" class="monet-form" @submit.prevent="sendManual">
        <UiInput v-model="manual" :label="t('receipts.upload.manualLabel')" :hint="t('receipts.upload.manualHint')"
          :error="manualInvalid ? t('receipts.upload.manualInvalid') : undefined"
          autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="60" @blur="manualTouched = true" />
        <button type="submit" class="monet-button" :disabled="!canSend || !manual.trim()">{{ t('receipts.upload.manualSubmit') }}</button>
      </form>
    </div>

    <section v-if="entries.length" class="monet-stack">
      <header class="monet-toolbar capture-queue-heading">
        <h2>{{ t('receipts.upload.queue') }}</h2>
        <div class="monet-actions">
          <button
            v-if="outbox.retryableCount > 0 && !outbox.syncing"
            type="button"
            class="monet-button monet-button--quiet"
            @click="outbox.flush()"
          >
            <RefreshCw :size="16" aria-hidden="true" />{{ t('capture.syncNow') }}
          </button>
          <button v-if="hasFinished" type="button" class="monet-button monet-button--quiet" @click="clearFinished">
            {{ t('receipts.upload.clear') }}
          </button>
        </div>
      </header>
      <ul class="monet-list" role="list">
        <li v-for="entry in entries" :key="entry.id" class="monet-stack">
          <strong>{{ entry.label }}</strong>
          <div class="monet-actions">
            <span class="monet-status" :class="entry.outcome ? indicators[entry.outcome].tone : (entry.queued ? 'monet-status--warning' : '')" role="status">
              <component
                :is="entry.outcome ? indicators[entry.outcome].icon : (entry.queued && entry.state === 'waiting' ? CloudOff : Clock)"
                :size="16"
                aria-hidden="true"
              />
              {{
                entry.outcome
                  ? outcomeText(entry.outcome, entry.code)
                  : entry.state === 'working'
                    ? t('capture.syncingNow')
                    : t('capture.savedOffline')
              }}
            </span>
            <button v-if="entry.queued && (entry.outcome === 'error' || entry.code === 'network')" type="button" class="monet-button" @click="retry(entry)">
              {{ t('capture.retry') }}
            </button>
            <button v-if="entry.queued" type="button" class="monet-button monet-button--quiet" @click="removePending(entry)">
              <Trash2 :size="16" aria-hidden="true" />{{ t('capture.removePending') }}
            </button>
          </div>
          <ReceiptCaptureResult
            v-if="!isChild && entry.receiptId"
            :receipt-id="entry.receiptId"
            :accounts="fullAccounts"
            :persons="persons"
            @scan-next="scanning = true"
          />
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.capture-queue-heading { margin: 0; }
.photo-alert-text { margin: 0; }
.scan-followup { border-inline-start: 3px solid var(--monet-signal); }
.followup-label { font-size: 0.9rem; }
.capture-chips { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.capture-chip { min-height: 44px; }
.capture-chip--active {
  border-color: var(--monet-signal);
  background: color-mix(in srgb, var(--monet-signal) 15%, var(--monet-surface));
  font-weight: 600;
}
.preset-pill { display: inline-flex; align-items: center; gap: 0.15rem; }
.preset-remove { min-width: 32px; min-height: 32px; }
</style>
