<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ArrowLeft, Pencil, RefreshCw, X } from '@lucide/vue'
import { api } from '@/api/client'
import {
  addShoppingListItem,
  createShoppingList,
  type ShoppingListSuggestion,
} from '@/api/shopping'
import {
  isReceiptAccount,
  type Account,
  type EventOption,
  type PersonName,
  type Receipt,
  type ReceiptItem,
  type TagLabel,
  type Transaction,
} from '@/api/types'
import ReceiptPayment from '@/components/ReceiptPayment.vue'
import ReceiptClassificationPanel from '@/components/ReceiptClassificationPanel.vue'
import ReceiptDiscountDialog from '@/components/ReceiptDiscountDialog.vue'
import ReceiptStatus from '@/components/ReceiptStatus.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiMultiPicker from '@/components/ui/UiMultiPicker.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'

const { t, te, locale } = useI18n()
const route = useRoute()
const router = useRouter()

const receipt = ref<Receipt | null>(null)
const transaction = ref<Transaction | null>(null)
const accounts = ref<Account[]>([])
const persons = ref<PersonName[]>([])
const loading = ref(false)
const error = ref('')
const notice = ref('')
const reprocessing = ref(false)

const id = computed(() => String(route.params.id))
const money = (amount: string): string => formatMoney(amount, receipt.value?.currency ?? 'EUR', locale.value)
const backTarget = computed(() => ({ name: 'transactions', query: route.query }))
const backLabel = computed(() =>
  t(route.query.tab === 'unbooked' ? 'receipts.detail.backUnbooked' : 'receipts.detail.backToTransactions'),
)

async function load(): Promise<void> {
  const receiptId = id.value
  if (receipt.value?.id !== receiptId) {
    receipt.value = null
    transaction.value = null
  }
  loading.value = true
  error.value = ''
  try {
    const detail = await api<Receipt>('GET', `/receipts/${receiptId}`)
    if (id.value !== receiptId) return
    receipt.value = detail
    if (detail.transactionId) {
      try {
        const tx = await api<Transaction>('GET', `/transactions/${detail.transactionId}`)
        if (id.value === receiptId) transaction.value = tx
      } catch {
        if (id.value === receiptId) transaction.value = null
      }
    } else {
      transaction.value = null
    }
  } catch (e) {
    if (id.value === receiptId) error.value = errorText(e, t)
  } finally {
    if (id.value === receiptId) loading.value = false
  }
}

async function reprocess(): Promise<void> {
  const receiptId = id.value
  reprocessing.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await api<Pick<Receipt, 'status'>>('POST', `/receipts/${receiptId}/reprocess`)
    if (id.value !== receiptId) return
    if (result.status !== 'FAILED') notice.value = t('receipts.detail.reprocessed')
    await load()
  } catch (e) {
    if (id.value === receiptId) error.value = errorText(e, t)
  } finally {
    reprocessing.value = false
  }
}

const classifying = ref<string | null>(null)
const allocatingDiscount = ref<ReceiptItem | null>(null)
const picking = ref<ReceiptItem | null>(null)
const pickError = ref('')
const saving = ref(false)
const eventId = ref<string | null>(null)
const tagIds = ref<string[]>([])
const assignmentOptions = ref<{ events: EventOption[]; tags: TagLabel[] } | null>(null)

function onDiscountSaved(updated: Receipt): void {
  receipt.value = updated
  allocatingDiscount.value = null
  notice.value = t('receipts.detail.saved')
}

const editingTxTags = ref(false)
const txTagIds = ref<string[]>([])
const txTagOptions = ref<TagLabel[] | null>(null)
const txActionError = ref('')
const txBusy = ref(false)
const confirmingDelete = ref(false)

async function openTxTags(): Promise<void> {
  const tx = transaction.value
  if (!tx) return
  txTagIds.value = tx.tags.map(({ id }) => id)
  txActionError.value = ''
  editingTxTags.value = true
  if (!txTagOptions.value) {
    try {
      txTagOptions.value = await api<TagLabel[]>('GET', '/tags')
    } catch (e) {
      txActionError.value = errorText(e, t)
    }
  }
}

async function saveTxTags(): Promise<void> {
  const tx = transaction.value
  if (!tx || txBusy.value) return
  txBusy.value = true
  txActionError.value = ''
  try {
    await api('PUT', `/tags/assignments/TRANSACTION/${tx.id}`, { tagIds: txTagIds.value, updatedAt: tx.updatedAt })
    editingTxTags.value = false
    notice.value = t('receipts.detail.saved')
    await load()
  } catch (e) {
    txActionError.value = errorText(e, t)
  } finally {
    txBusy.value = false
  }
}

async function confirmDeleteTransaction(): Promise<void> {
  const tx = transaction.value
  if (!tx || txBusy.value) return
  txBusy.value = true
  txActionError.value = ''
  try {
    await api('DELETE', `/transactions/${tx.id}`)
    confirmingDelete.value = false
    await router.push(backTarget.value)
  } catch (e) {
    txActionError.value = errorText(e, t)
  } finally {
    txBusy.value = false
  }
}

function startPick(item: ReceiptItem): void {
  picking.value = item
  eventId.value = item.eventId
  tagIds.value = item.tags.map(({ id }) => id)
  pickError.value = ''
  assignmentOptions.value = null
  void loadAssignmentOptions(item.id)
}

async function loadAssignmentOptions(itemId: string): Promise<void> {
  try {
    const [events, tags] = await Promise.all([api<EventOption[]>('GET', '/events/options'), api<TagLabel[]>('GET', '/tags')])
    if (picking.value?.id === itemId) assignmentOptions.value = { events, tags }
  } catch (e) {
    if (picking.value?.id === itemId) pickError.value = errorText(e, t)
  }
}

const shoppingSuggestion = ref<ShoppingListSuggestion | null>(null)
const suggestionListId = ref<string>('')
const suggestionNewListName = ref('')
const suggestionQuantity = ref('1')
const suggestionSaving = ref(false)
const suggestionError = ref('')

function openShoppingSuggestion(suggestion: ShoppingListSuggestion): void {
  shoppingSuggestion.value = suggestion
  suggestionListId.value = suggestion.lists[0]?.id ?? ''
  suggestionNewListName.value = suggestion.eventName
  suggestionQuantity.value = suggestion.suggestedItem.quantity
  suggestionError.value = ''
}

function dismissShoppingSuggestion(): void {
  if (suggestionSaving.value) return
  shoppingSuggestion.value = null
  suggestionError.value = ''
}

async function acceptShoppingSuggestion(): Promise<void> {
  const suggestion = shoppingSuggestion.value
  if (!suggestion || suggestionSaving.value) return
  const qtyClean = suggestionQuantity.value.trim().replace(',', '.')
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(qtyClean) || Number(qtyClean) <= 0) {
    suggestionError.value = t('receipts.detail.shoppingPrompt.invalidQuantity')
    return
  }
  suggestionSaving.value = true
  suggestionError.value = ''
  try {
    let targetListId = suggestionListId.value
    let targetListName = suggestion.lists.find((l) => l.id === targetListId)?.name ?? suggestion.eventName
    if (!suggestion.lists.length) {
      const listName = suggestionNewListName.value.trim() || suggestion.eventName
      const created = await createShoppingList({ name: listName, eventId: suggestion.eventId })
      targetListId = created.id
      targetListName = created.name
    }
    if (!targetListId) return
    const item = suggestion.suggestedItem
    await addShoppingListItem(targetListId, {
      productId: item.productId,
      productVariantId: item.productVariantId,
      customName: item.customName,
      quantity: qtyClean,
      unit: item.unit,
      status: 'PURCHASED',
      purchasedReceiptItemId: item.purchasedReceiptItemId,
    })
    shoppingSuggestion.value = null
    notice.value = t('receipts.detail.shoppingPrompt.addedNotice', {
      item: item.label,
      list: targetListName,
    })
  } catch (e) {
    suggestionError.value = errorText(e, t)
  } finally {
    suggestionSaving.value = false
  }
}

async function savePick(): Promise<void> {
  const item = picking.value
  if (!item) return
  const assignments: { eventId?: string | null; tagIds?: string[] } = {}
  if (assignmentOptions.value) {
    if (eventId.value !== item.eventId) assignments.eventId = eventId.value
    if (tagIds.value.length !== item.tags.length || item.tags.some(({ id }) => !tagIds.value.includes(id))) {
      assignments.tagIds = tagIds.value
    }
  }
  if (!Object.keys(assignments).length) {
    picking.value = null
    return
  }
  saving.value = true
  pickError.value = ''
  try {
    const updated = await api<{ shoppingListSuggestion?: ShoppingListSuggestion | null }>(
      'PUT',
      `/receipt-items/${item.id}`,
      { ...assignments, updatedAt: item.updatedAt },
    )
    picking.value = null
    notice.value = t('receipts.detail.saved')
    await load()
    if (updated?.shoppingListSuggestion) {
      openShoppingSuggestion(updated.shoppingListSuggestion)
    }
  } catch (e) {
    pickError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

const canEdit = computed(() => !receipt.value?.accountId || accounts.value.some((account) => account.id === receipt.value?.accountId && account.access === 'WRITE'))
const sections = computed(() => [
  { title: t('receipts.detail.items'), lines: receipt.value?.items?.filter((item) => item.kind !== 'DISCOUNT') ?? [] },
  { title: t('capture.adjustments'), lines: receipt.value?.items?.filter((item) => item.kind === 'DISCOUNT') ?? [] },
])
const qty = (q: string): string => String(Number(q))

const address = computed((): string => {
  const l = receipt.value?.location
  if (!l) return ''
  const street = [l.street, l.number].filter(Boolean).join(' ')
  const town = [l.postalCode, l.municipality].filter(Boolean).join(' ')
  return [street, town].filter(Boolean).join(', ')
})

onMounted(() => {
  void load()
  void Promise.all([api<Account[]>('GET', '/accounts?minimumAccess=READ'), api<PersonName[]>('GET', '/persons/names')])
    .then(([available, people]) => {
      accounts.value = available.filter(isReceiptAccount)
      persons.value = people
    })
    .catch(() => { /* The receipt is still available when payment options cannot load. */ })
})
watch(id, () => {
  picking.value = null
  classifying.value = null
  allocatingDiscount.value = null
  shoppingSuggestion.value = null
  editingTxTags.value = false
  confirmingDelete.value = false
  notice.value = ''
  void load()
})
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div>
      <RouterLink class="monet-button monet-button--quiet" :to="backTarget">
        <ArrowLeft :size="18" aria-hidden="true" />{{ backLabel }}
      </RouterLink>
    </div>
    <div v-if="error" class="monet-notice monet-notice--error" role="alert">
      {{ error }}
      <button type="button" class="monet-button" @click="load">{{ t('common.reload') }}</button>
    </div>
    <div v-if="notice" class="monet-notice monet-notice--success monet-actions" role="status">
      {{ notice }}
      <button type="button" class="monet-icon-button monet-button--quiet" :aria-label="t('common.close')" @click="notice = ''">
        <X :size="16" aria-hidden="true" />
      </button>
    </div>
    <p v-if="loading" class="monet-notice" role="status">{{ t('common.loading') }}</p>

    <template v-if="receipt">
      <header class="monet-toolbar receipt-detail-heading">
        <div class="monet-stack receipt-title">
          <h1>{{ receipt.merchantName ?? t('receipts.title') }}</h1>
          <p v-if="address" class="monet-muted">{{ address }}</p>
          <div class="monet-actions">
            <ReceiptStatus :status="receipt.status" />
            <span v-if="receipt.occurredOn" class="monet-muted monet-number">{{ receipt.occurredOn }}</span>
          </div>
        </div>
        <strong v-if="receipt.totalAmount" class="receipt-total monet-number">{{ money(receipt.totalAmount) }}</strong>
      </header>

      <div v-if="receipt.status === 'FAILED' || receipt.status === 'NEEDS_REVIEW'" class="monet-actions">
        <button type="button" class="monet-button" :disabled="reprocessing" :aria-busy="reprocessing" @click="reprocess">
          <RefreshCw :size="18" aria-hidden="true" />{{ t('receipts.detail.reprocess') }}
        </button>
      </div>
      <p v-if="receipt.status === 'FAILED' && receipt.failureReason" class="monet-notice monet-notice--error">
        {{ t('receipts.failure.' + receipt.failureReason) }}
      </p>
      <div v-if="receipt.status === 'DUPLICATE'" class="monet-notice monet-actions">
        {{ t('receipts.detail.duplicateOf') }}
        <RouterLink v-if="receipt.duplicateOfReceiptId" class="monet-button"
          :to="{ name: 'receipt', params: { id: receipt.duplicateOfReceiptId }, query: route.query }">{{ t('receipts.detail.openOriginal') }}</RouterLink>
      </div>
      <div v-if="!receipt.accountId && receipt.status !== 'FAILED' && receipt.status !== 'DUPLICATE'" class="monet-notice monet-notice--warning monet-actions">
        {{ t('receipts.detail.needsAccount') }}
        <RouterLink class="monet-button" :to="{ name: 'inbox' }">{{ t('receipts.detail.openInbox') }}</RouterLink>
      </div>
      <p v-for="reason in receipt.reviewReasons" :key="reason" class="monet-notice monet-notice--warning">
        {{ te('receipts.reviewReason.' + reason) ? t('receipts.reviewReason.' + reason) : reason }}
      </p>

      <ReceiptPayment :receipt="receipt" :accounts="accounts" :persons="persons" @updated="load" @stale="load" />

      <section v-if="transaction && (transaction.deleted || transaction.tags.length || transaction.canEdit)"
        class="monet-panel monet-stack transaction-ledger-meta" :aria-label="t('transactions.viewEntry')">
        <p v-if="transaction.deleted" class="monet-notice">{{ t('transactions.deleted') }}</p>
        <div v-if="transaction.tags.length" class="monet-actions">
          <span class="monet-muted">{{ t('receipts.detail.transactionTags') }}:</span>
          <span v-for="tag in transaction.tags" :key="tag.id" class="monet-status">{{ tag.name }}</span>
        </div>
        <div v-if="!transaction.deleted && transaction.canEdit" class="monet-actions">
          <button type="button" class="monet-button" @click="openTxTags">
            {{ t('tags.editAssignments') }}
          </button>
          <button type="button" class="monet-button monet-button--danger"
            @click="confirmingDelete = true; txActionError = ''">
            {{ t('common.delete') }}
          </button>
        </div>
      </section>

      <div v-if="receipt.reviewReasons.includes('TOTAL_MISMATCH')">
        <RouterLink class="monet-button" :to="{ name: 'inbox', query: { receipt: receipt.id, type: 'RECEIPT_TOTAL_MISMATCH' } }">
          {{ t('capture.reviewTotal') }}
        </RouterLink>
      </div>

      <template v-for="section in sections" :key="section.title">
        <section v-if="section.lines.length" class="monet-stack">
          <h2>{{ section.title }}</h2>
          <ul class="monet-list" role="list">
            <li v-for="item in section.lines" :key="item.id" class="receipt-line">
              <div class="monet-toolbar receipt-line-heading">
                <strong>{{ item.rawName }}</strong>
                <span class="monet-number">{{ t('capture.lineAmount', { quantity: qty(item.quantity), amount: money(item.totalPrice) }) }}</span>
              </div>
              <p v-if="item.reviewedTotalPrice !== null" class="monet-number">
                {{ t('capture.reviewedAmount', { amount: money(item.reviewedTotalPrice) }) }}
              </p>
              <p v-if="item.kind === 'ITEM' && item.allocatedDiscountTotal && item.netTotalPrice" class="monet-number monet-status">
                {{ t('receipts.detail.netAfterDiscount', { net: money(item.netTotalPrice), discount: money(item.allocatedDiscountTotal) }) }}
              </p>
              <div v-if="item.kind === 'DISCOUNT'" class="monet-actions">
                <span
                  v-if="item.unallocatedDiscountTotal && item.unallocatedDiscountTotal !== '0.00'"
                  class="monet-status monet-status--warning"
                >
                  {{ t('receipts.detail.discountUnallocated', { amount: money(item.unallocatedDiscountTotal) }) }}
                </span>
                <span v-else-if="item.allocatedOutTotal" class="monet-status">
                  {{ t('receipts.detail.discountAllocated') }}
                </span>
              </div>
              <p v-if="item.normalizedUnitPrice && item.normalizedUnit" class="monet-muted monet-number">
                {{ t('capture.unitPrice', { price: item.normalizedUnitPrice, unit: t('catalogue.units.' + item.normalizedUnit) }) }}
              </p>
              <span v-if="item.itemType && !['K', 'Z'].includes(item.itemType)" class="monet-status monet-status--warning">
                {{ t('capture.lineType', { type: item.itemType }) }}
              </span>
              <p v-if="item.eventName" class="monet-muted">{{ item.eventName }}</p>
              <div v-if="item.tags.length" class="monet-actions">
                <span v-for="tag in item.tags" :key="tag.id" class="monet-status">{{ tag.name }}</span>
              </div>
              <div class="monet-actions">
                <span v-if="item.productName">{{ [item.productName, item.variantName].filter(Boolean).join(' · ') }}</span>
                <button v-if="item.kind === 'ITEM' && canEdit" type="button" class="monet-button"
                  :aria-label="t('classification.title')" @click="classifying = item.id">
                  {{ t(item.productName ? 'common.edit' : 'receipts.detail.choose') }}
                </button>
                <button v-if="item.kind === 'DISCOUNT' && canEdit" type="button" class="monet-button"
                  @click="allocatingDiscount = item">
                  {{ t(item.discountAllocations?.length ? 'receipts.detail.editDiscountAllocation' : 'receipts.detail.allocateDiscount') }}
                </button>
                <button v-if="canEdit" type="button" class="monet-icon-button monet-button--quiet"
                  :aria-label="t('events.assignment')" @click="startPick(item)"><Pencil :size="18" aria-hidden="true" /></button>
              </div>
            </li>
          </ul>
        </section>
      </template>
    </template>
  </section>

  <ReceiptClassificationPanel v-if="classifying" :key="classifying" :item-id="classifying"
    @skipped="classifying = null" @saved="classifying = null; load()" />

  <ReceiptDiscountDialog
    v-if="receipt"
    :receipt="receipt"
    :discount-item="allocatingDiscount"
    @close="allocatingDiscount = null"
    @saved="onDiscountSaved"
  />

  <UiDialog :model-value="picking !== null" :title="picking?.rawName ?? ''" :busy="saving" placement="editor"
    @update:model-value="picking = null">
    <form v-if="picking" class="monet-form" @submit.prevent="savePick">
      <template v-if="assignmentOptions">
        <UiPicker v-model="eventId" :label="t('events.assignment')" clearable
          :items="assignmentOptions.events.map(({ id, name }) => ({ value: id, title: name }))" />
        <UiMultiPicker v-model="tagIds" :label="t('nav.tags')" :items="assignmentOptions.tags" />
      </template>
      <p v-if="pickError" class="monet-notice monet-notice--error" role="alert">{{ pickError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="saving" @click="picking = null">{{ t('common.cancel') }}</button>
        <button type="submit" class="monet-button monet-button--primary" :disabled="saving || !assignmentOptions" :aria-busy="saving">{{ t('common.save') }}</button>
      </footer>
    </form>
  </UiDialog>

  <UiDialog
    :model-value="shoppingSuggestion !== null"
    :title="t('receipts.detail.shoppingPrompt.title')"
    :busy="suggestionSaving"
    placement="editor"
    @update:model-value="(open) => { if (!open) dismissShoppingSuggestion() }"
  >
    <form v-if="shoppingSuggestion" class="monet-form" data-test="shopping-suggestion-form" @submit.prevent="acceptShoppingSuggestion">
      <p>
        {{
          t(
            shoppingSuggestion.lists.length
              ? 'receipts.detail.shoppingPrompt.existingHint'
              : 'receipts.detail.shoppingPrompt.createHint',
            {
              item: shoppingSuggestion.suggestedItem.label,
              event: shoppingSuggestion.eventName,
            },
          )
        }}
      </p>
      <UiSelect
        v-if="shoppingSuggestion.lists.length > 1"
        v-model="suggestionListId"
        :label="t('receipts.detail.shoppingPrompt.targetList')"
        :items="shoppingSuggestion.lists.map((l) => ({ value: l.id, title: l.name }))"
      />
      <UiInput
        v-else-if="!shoppingSuggestion.lists.length"
        v-model="suggestionNewListName"
        :label="t('receipts.detail.shoppingPrompt.newListName')"
        maxlength="120"
      />
      <UiInput
        v-model="suggestionQuantity"
        :label="t('receipts.detail.shoppingPrompt.quantity')"
        inputmode="decimal"
      />
      <p v-if="suggestionError" class="monet-notice monet-notice--error" role="alert">{{ suggestionError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="suggestionSaving" @click="dismissShoppingSuggestion">
          {{ t('receipts.detail.shoppingPrompt.notNow') }}
        </button>
        <button
          type="submit"
          class="monet-button monet-button--primary"
          :disabled="suggestionSaving"
          :aria-busy="suggestionSaving"
        >
          {{
            t(
              shoppingSuggestion.lists.length
                ? 'receipts.detail.shoppingPrompt.addAction'
                : 'receipts.detail.shoppingPrompt.createAction',
            )
          }}
        </button>
      </footer>
    </form>
  </UiDialog>

  <UiDialog v-model="editingTxTags" :title="t('tags.editAssignments')" :busy="txBusy" placement="editor">
    <form class="monet-form" @submit.prevent="saveTxTags">
      <UiMultiPicker v-if="txTagOptions" v-model="txTagIds" :label="t('nav.tags')" :items="txTagOptions" />
      <p v-else-if="!txActionError" class="monet-notice" role="status">{{ t('common.loading') }}</p>
      <p v-if="txActionError" class="monet-notice monet-notice--error" role="alert">{{ txActionError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="txBusy" @click="editingTxTags = false">{{ t('common.cancel') }}</button>
        <button type="submit" class="monet-button monet-button--primary" :disabled="txBusy || !txTagOptions" :aria-busy="txBusy">{{ t('common.save') }}</button>
      </footer>
    </form>
  </UiDialog>

  <UiDialog v-model="confirmingDelete" :title="t('common.delete')" :busy="txBusy" placement="editor">
    <div class="monet-form">
      <p>{{ t('transactions.deleteConfirm') }}</p>
      <p v-if="txActionError" class="monet-notice monet-notice--error" role="alert">{{ txActionError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="txBusy" @click="confirmingDelete = false">{{ t('common.cancel') }}</button>
        <button type="button" class="monet-button monet-button--danger" :disabled="txBusy" :aria-busy="txBusy" @click="confirmDeleteTransaction">
          {{ t('common.delete') }}
        </button>
      </footer>
    </div>
  </UiDialog>
</template>

<style scoped>
.receipt-detail-heading, .receipt-line-heading { margin: 0; }
.receipt-title { gap: 0.5rem; }
.receipt-total { color: var(--monet-text); font-size: clamp(1.25rem, 4vw, 2rem); }
.receipt-line { display: grid; justify-items: start; gap: 0.375rem; }
.receipt-line-heading { width: 100%; }
</style>
