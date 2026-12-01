<script setup lang="ts">
import { Camera, CircleAlert, CircleCheck, CircleHelp, Clock, CloudOff, Copy, ImageUp, QrCode, RefreshCw, Trash2 } from '@lucide/vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { listPaymentInstruments, type PaymentInstrument } from '@/api/paymentInstruments'
import { isReceiptAccount, type Account, type PersonName } from '@/api/types'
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

function restorePaymentDefaults(): void {
  const saved = devicePreference<{ account: string | null; card?: string | null; payer?: string | null; beneficiary: string | null }>(
    paymentKey.value,
    { account: null, card: null, payer: null, beneficiary: null },
  )
  accountId.value = accounts.value.find(({ id }) => id === saved.account)?.id ?? null
  paymentInstrumentId.value = cards.value.find((card) => card.id === saved.card && card.accountId === accountId.value)?.id ?? null
  payerPersonId.value = persons.value.find(({ id }) => id === saved.payer)?.id ?? null
  beneficiaryId.value = persons.value.find(({ id }) => id === saved.beneficiary)?.id ?? null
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
  if (camera && loaded.value) scanning.value = true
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
  addCode(uid)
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
  void outbox.load(auth.user?.id ?? null)
  void load()
})
</script>

<template>
  <div class="monet-stack">
    <div v-if="loadError" class="monet-notice monet-notice--error" role="alert">
      {{ loadError }}
      <button type="button" class="monet-button" @click="load">{{ t('common.reload') }}</button>
    </div>

    <p v-if="usingCachedMetadata" class="monet-muted" role="status">{{ t('capture.offlineMetadataNote') }}</p>

    <div class="monet-form__grid monet-panel">
      <UiPicker v-if="!isChild" v-model="accountId" :label="t('receipts.upload.account')"
        :items="accounts.map(({ id, name }) => ({ value: id, title: name }))" :placeholder="t('capture.assignLater')" clearable />
      <UiPicker v-if="!isChild && accountCards.length" v-model="paymentInstrumentId" :label="t('paymentInstruments.card')"
        :items="accountCards" :placeholder="t('paymentInstruments.directAccount')" clearable />
      <UiPicker v-if="!isChild" v-model="payerPersonId" :label="t('paymentInstruments.payer') + ' (' + t('common.optional') + ')'"
        :items="persons.map(({ id, name }) => ({ value: id, title: name }))" :placeholder="t('paymentInstruments.unknownPayer')" clearable />
      <UiPicker v-model="beneficiaryId" :label="t('receipts.upload.beneficiary') + ' (' + t('common.optional') + ')'"
        :items="persons.map(({ id, name }) => ({ value: id, title: name }))" :placeholder="t('common.household')" clearable />
      <BalanceImpactSelect v-if="!isChild" v-model="affectsBalance" />
    </div>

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
</style>
