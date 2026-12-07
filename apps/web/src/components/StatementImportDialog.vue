<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { listAccountPaymentInstruments, type PaymentInstrument } from '@/api/paymentInstruments'
import {
  commitStatementImport,
  previewStatementCsv,
  STATEMENT_PRESETS,
  type StatementColumnMapping,
  type StatementCommitResult,
  type StatementPreset,
  type StatementPreview,
  type StatementPreviewRow,
} from '@/api/statementImport'
import type { Account, Category, PersonName } from '@/api/types'
import BalanceImpactSelect from '@/components/BalanceImpactSelect.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'

const props = defineProps<{ accounts: Account[]; initialAccountId?: string | null }>()
const emit = defineEmits<{ closed: []; imported: [] }>()
const { t, locale } = useI18n()

const writableAccounts = computed(() => props.accounts.filter((a) => !a.archived && a.access === 'WRITE'))
const accountId = ref<string | null>(
  props.initialAccountId && writableAccounts.value.some((a) => a.id === props.initialAccountId)
    ? props.initialAccountId
    : writableAccounts.value[0]?.id ?? null,
)
const preset = ref<StatementPreset>('AUTO')
const file = ref<File | null>(null)
const showMapping = ref(false)
const customMapping = ref<Partial<StatementColumnMapping>>({})
const preview = ref<StatementPreview | null>(null)
const selectedRows = ref<Set<number>>(new Set())
const rowCategories = ref<Record<number, string | null>>({})
const rememberRuleRows = ref<Set<number>>(new Set())
const affectsBalance = ref(true)
const applyClosingBalance = ref(false)
const defaultCardId = ref<string | null>(null)
const defaultPayerId = ref<string | null>(null)
const categories = ref<Category[]>([])
const persons = ref<PersonName[]>([])
const cards = ref<PaymentInstrument[]>([])
const loading = ref(false)
const committing = ref(false)
const error = ref('')
const result = ref<StatementCommitResult | null>(null)

const selectedAccount = computed(() => writableAccounts.value.find((a) => a.id === accountId.value) ?? null)
const presetItems = computed(() => STATEMENT_PRESETS.map((value) => ({ value, title: t(`statementImport.presets.${value}`) })))
const delimiterItems = computed((): { value: ',' | ';' | '\t'; title: string }[] => [
  { value: ',', title: t('statementImport.delimiters.comma') },
  { value: ';', title: t('statementImport.delimiters.semicolon') },
  { value: '\t', title: t('statementImport.delimiters.tab') },
])
const headerOptions = computed(() =>
  (preview.value?.headers ?? []).map((title, index) => ({ value: String(index), title: title || `#${index + 1}` })),
)
const columnValue = (value: number | undefined): string | null => (value === undefined ? null : String(value))
const categoryOptions = computed(() =>
  categories.value.map((c) => ({ value: c.id, title: locale.value === 'sk' ? c.nameSk : c.nameEn })),
)
const cardOptions = computed(() =>
  cards.value.filter((c) => !c.archivedAt).map((c) => ({ value: c.id, title: c.label })),
)
const personOptions = computed(() => persons.value.map(({ id, name }) => ({ value: id, title: name })))

const importableRows = computed(() => (preview.value?.rows ?? []).filter((r) => r.status !== 'SKIPPED' && !r.currencyMismatch))
const chosenRows = computed(() => importableRows.value.filter((r) => selectedRows.value.has(r.rowNumber)))
const canCommit = computed(() => Boolean(accountId.value && preview.value && (chosenRows.value.length > 0 || (applyClosingBalance.value && preview.value.closingBalance))))

const money = (amount: string, currency?: string) => {
  const code = currency ?? selectedAccount.value?.currency ?? 'EUR'
  if (code === 'EUR' || code === 'USD' || code === 'CZK' || code === 'PLN' || code === 'HUF') {
    return formatMoney(amount, code, locale.value)
  }
  return `${amount} ${code}`
}

async function loadOptions(): Promise<void> {
  try {
    const [cats, people] = await Promise.all([
      api<Category[]>('GET', '/categories'),
      api<PersonName[]>('GET', '/persons/names'),
    ])
    categories.value = cats
    persons.value = people
  } catch {
    // Optional categorization fields remain empty if options fail to load.
  }
}

async function loadCards(id: string | null): Promise<void> {
  cards.value = []
  defaultCardId.value = null
  if (!id) return
  try {
    const res = await listAccountPaymentInstruments(id)
    cards.value = res.items
  } catch {
    cards.value = []
  }
}

watch(accountId, (next) => {
  preview.value = null
  result.value = null
  error.value = ''
  void loadCards(next)
  if (next && file.value) void runPreview()
})

async function runPreview(useCustomMapping = false): Promise<void> {
  if (!accountId.value || !file.value) return
  loading.value = true
  error.value = ''
  result.value = null
  try {
    const res = await previewStatementCsv(accountId.value, file.value, {
      preset: preset.value,
      mapping: useCustomMapping ? customMapping.value : undefined,
    })
    preview.value = res
    customMapping.value = { ...res.mapping }
    affectsBalance.value = res.account.defaultAffectsBalance
    applyClosingBalance.value = false
    const prefilled: Record<number, string | null> = {}
    for (const r of res.rows) {
      if (r.suggestedRule?.categoryId) prefilled[r.rowNumber] = r.suggestedRule.categoryId
    }
    rowCategories.value = prefilled
    rememberRuleRows.value = new Set()
    selectedRows.value = new Set(
      res.rows.filter((r) => r.status === 'NEW' && !r.currencyMismatch).map((r) => r.rowNumber),
    )
    if (preset.value === 'GENERIC') showMapping.value = true
  } catch (cause) {
    preview.value = null
    error.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const picked = input.files?.[0] ?? null
  file.value = picked
  if (picked && accountId.value) void runPreview()
}

function onPresetChange(next: StatementPreset): void {
  preset.value = next
  if (next === 'GENERIC') showMapping.value = true
  if (file.value && accountId.value) void runPreview(false)
}

function toggleRow(row: StatementPreviewRow): void {
  const next = new Set(selectedRows.value)
  if (next.has(row.rowNumber)) next.delete(row.rowNumber)
  else next.add(row.rowNumber)
  selectedRows.value = next
}

function toggleRememberRule(rowNumber: number): void {
  const next = new Set(rememberRuleRows.value)
  if (next.has(rowNumber)) next.delete(rowNumber)
  else next.add(rowNumber)
  rememberRuleRows.value = next
}

function selectAllNew(): void {
  if (!preview.value) return
  selectedRows.value = new Set(
    preview.value.rows.filter((r) => r.status === 'NEW' && !r.currencyMismatch).map((r) => r.rowNumber),
  )
}

function clearSelection(): void {
  selectedRows.value = new Set()
}

function updateColumn(field: keyof StatementColumnMapping, raw: string | null): void {
  const next: Partial<StatementColumnMapping> = { ...customMapping.value }
  if (raw === null) delete next[field]
  else (next as Record<string, unknown>)[field] = Number(raw)
  if (field === 'amountColumn' && raw !== null) {
    delete next.debitColumn
    delete next.creditColumn
  }
  if ((field === 'debitColumn' || field === 'creditColumn') && raw !== null) {
    delete next.amountColumn
  }
  customMapping.value = next
}

async function commit(): Promise<void> {
  if (!canCommit.value || !accountId.value || !preview.value || committing.value) return
  committing.value = true
  error.value = ''
  try {
    const res = await commitStatementImport(accountId.value, {
      affectsBalance: affectsBalance.value,
      rows: chosenRows.value.map((r) => {
        const chosenCategory = rowCategories.value[r.rowNumber] ?? null
        const remember = rememberRuleRows.value.has(r.rowNumber) && chosenCategory
        const ruleField = r.counterparty ? 'COUNTERPARTY' as const : 'DESCRIPTION' as const
        const rulePattern = (r.counterparty || r.description || '').trim().slice(0, 200)
        return {
          occurredOn: r.occurredOn,
          type: r.type,
          amount: r.amount,
          description: (r.suggestedRule?.cleanDescription ?? r.description) || null,
          categoryId: chosenCategory,
          incomeSourceId: r.suggestedRule?.incomeSourceId ?? null,
          beneficiaryId: r.suggestedRule?.beneficiaryId ?? null,
          eventId: r.suggestedRule?.eventId ?? null,
          ...(r.type === 'EXPENSE' ? { paymentInstrumentId: defaultCardId.value, payerPersonId: defaultPayerId.value } : {}),
          ...(remember && rulePattern
            ? { rememberRule: { name: rulePattern.slice(0, 120), field: ruleField, matchMode: 'CONTAINS' as const, pattern: rulePattern } }
            : {}),
        }
      }),
      reconcileBalance:
        applyClosingBalance.value && preview.value.closingBalance
          ? { date: preview.value.closingBalance.date, bankBalance: preview.value.closingBalance.bankBalance }
          : null,
    })
    result.value = res
    emit('imported')
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    committing.value = false
  }
}

onMounted(() => {
  void loadOptions()
  void loadCards(accountId.value)
})
</script>

<template>
  <UiDialog :model-value="true" :title="t('statementImport.title')" placement="editor" :busy="loading || committing" @update:model-value="emit('closed')">
    <div class="monet-form statement-import">
      <div v-if="result" class="monet-stack">
        <p class="monet-notice monet-notice--success" role="status">
          {{ t('statementImport.importedSummary', { count: result.importedCount }) }}
          <span v-if="result.adjustmentId"> {{ t('statementImport.reconciledSummary') }}</span>
        </p>
        <p class="monet-muted monet-number">
          {{ t('accounts.balance') }}: {{ money(result.balance) }}
        </p>
        <footer class="monet-form__footer">
          <button type="button" class="monet-button monet-button--primary" @click="emit('closed')">{{ t('common.close') }}</button>
        </footer>
      </div>

      <template v-else>
        <div class="monet-form__grid">
          <UiPicker
            v-model="accountId"
            :label="t('transactions.account')"
            :disabled="loading || committing"
            :items="writableAccounts.map(({ id, name, currency }) => ({ value: id, title: `${name} (${currency})` }))"
          />
          <UiSelect
            :model-value="preset"
            :label="t('statementImport.preset')"
            :disabled="loading || committing"
            :items="presetItems"
            @update:model-value="(v) => onPresetChange(v as StatementPreset)"
          />
        </div>

        <label class="statement-file">
          <span>{{ t('statementImport.chooseFile') }}</span>
          <input type="file" accept=".csv,text/csv,text/plain" :disabled="loading || committing || !accountId" @change="onFileChange" />
        </label>

        <p v-if="loading" class="monet-notice" role="status">{{ t('common.loading') }}</p>
        <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

        <template v-if="preview">
          <div class="monet-toolbar statement-summary">
            <p class="monet-muted">
              {{ t('statementImport.detectedFormat', { format: t(`statementImport.presets.${preview.detectedPreset}`) }) }} ·
              <strong>{{ t('statementImport.counts', preview.summary) }}</strong>
            </p>
            <button type="button" class="monet-button monet-button--quiet" @click="showMapping = !showMapping">
              {{ t(showMapping ? 'statementImport.hideMapping' : 'statementImport.adjustMapping') }}
            </button>
          </div>

          <div v-if="showMapping" class="monet-panel monet-form">
            <div class="monet-form__grid">
              <UiSelect
                :model-value="customMapping.delimiter ?? preview.delimiter"
                :label="t('statementImport.delimiter')"
                :items="delimiterItems"
                @update:model-value="(v) => { customMapping = { ...customMapping, delimiter: v as ',' | ';' | '\t' } }"
              />
              <UiPicker
                :model-value="columnValue(customMapping.dateColumn)"
                :label="t('statementImport.columns.date')"
                :items="headerOptions"
                @update:model-value="(v) => updateColumn('dateColumn', v)"
              />
              <UiPicker
                :model-value="columnValue(customMapping.amountColumn)"
                :label="t('statementImport.columns.amount')"
                :items="headerOptions"
                clearable
                @update:model-value="(v) => updateColumn('amountColumn', v)"
              />
              <UiPicker
                :model-value="columnValue(customMapping.debitColumn)"
                :label="t('statementImport.columns.debit')"
                :items="headerOptions"
                clearable
                @update:model-value="(v) => updateColumn('debitColumn', v)"
              />
              <UiPicker
                :model-value="columnValue(customMapping.creditColumn)"
                :label="t('statementImport.columns.credit')"
                :items="headerOptions"
                clearable
                @update:model-value="(v) => updateColumn('creditColumn', v)"
              />
              <UiPicker
                :model-value="columnValue(customMapping.descriptionColumn)"
                :label="t('statementImport.columns.description')"
                :items="headerOptions"
                clearable
                @update:model-value="(v) => updateColumn('descriptionColumn', v)"
              />
              <UiPicker
                :model-value="columnValue(customMapping.counterpartyColumn)"
                :label="t('statementImport.columns.counterparty')"
                :items="headerOptions"
                clearable
                @update:model-value="(v) => updateColumn('counterpartyColumn', v)"
              />
              <UiPicker
                :model-value="columnValue(customMapping.balanceColumn)"
                :label="t('statementImport.columns.balance')"
                :items="headerOptions"
                clearable
                @update:model-value="(v) => updateColumn('balanceColumn', v)"
              />
            </div>
            <div class="monet-actions">
              <button type="button" class="monet-button" :disabled="loading" @click="runPreview(true)">
                {{ t('statementImport.applyMapping') }}
              </button>
            </div>
          </div>

          <div class="monet-form__grid">
            <BalanceImpactSelect v-model="affectsBalance" :disabled="committing" />
            <UiPicker
              v-if="cardOptions.length"
              v-model="defaultCardId"
              :label="t('paymentInstruments.card')"
              :items="cardOptions"
              :placeholder="t('paymentInstruments.directAccount')"
              clearable
              :disabled="committing"
            />
            <UiPicker
              v-if="personOptions.length"
              v-model="defaultPayerId"
              :label="t('paymentInstruments.payer')"
              :items="personOptions"
              :placeholder="t('paymentInstruments.unknownPayer')"
              clearable
              :disabled="committing"
            />
          </div>

          <div class="monet-actions">
            <button type="button" class="monet-button monet-button--quiet" @click="selectAllNew">{{ t('statementImport.selectNew') }}</button>
            <button type="button" class="monet-button monet-button--quiet" @click="clearSelection">{{ t('statementImport.selectNone') }}</button>
            <span class="monet-muted">{{ t('statementImport.selectedCount', { count: chosenRows.length }) }}</span>
          </div>

          <ul class="statement-rows" role="list">
            <li v-for="row in preview.rows" :key="row.rowNumber" class="statement-row" :class="`statement-row--${row.status.toLowerCase()}`">
              <label class="statement-row__check">
                <input
                  type="checkbox"
                  :checked="selectedRows.has(row.rowNumber)"
                  :disabled="row.status === 'SKIPPED' || row.currencyMismatch || committing"
                  @change="toggleRow(row)"
                />
                <span class="monet-number">{{ row.occurredOn || '—' }}</span>
              </label>
              <div class="statement-row__body">
                <strong>{{ row.description || t('statementImport.noDescription') }}</strong>
                <div class="monet-actions">
                  <span class="monet-status" :class="{ 'monet-status--warning': row.currencyMismatch || row.status === 'SKIPPED' }">
                    {{
                      row.currencyMismatch
                        ? t('statementImport.currencyMismatch', { currency: row.currency })
                        : row.status === 'MATCHED'
                          ? t(row.match?.receiptId ? 'statementImport.matchedReceipt' : 'statementImport.matchedTransaction')
                          : t(`statementImport.status.${row.status}`)
                    }}
                  </span>
                  <small v-if="row.match" class="monet-muted">
                    {{ [row.match.occurredOn, row.match.merchantName ?? row.match.description].filter(Boolean).join(' · ') }}
                  </small>
                  <span v-if="row.suggestedRule" class="monet-status">
                    {{ t('transactionRules.matchedBadge', { name: row.suggestedRule.ruleName }) }}
                  </span>
                </div>
                <UiPicker
                  v-if="selectedRows.has(row.rowNumber) && categoryOptions.length"
                  :model-value="rowCategories[row.rowNumber] ?? null"
                  :label="t('transactions.category')"
                  :items="categoryOptions"
                  clearable
                  :disabled="committing"
                  @update:model-value="(v) => { rowCategories = { ...rowCategories, [row.rowNumber]: v as string | null } }"
                />
                <label
                  v-if="selectedRows.has(row.rowNumber) && rowCategories[row.rowNumber] && !row.suggestedRule && (row.counterparty || row.description)"
                  class="monet-check"
                >
                  <input
                    type="checkbox"
                    :checked="rememberRuleRows.has(row.rowNumber)"
                    :disabled="committing"
                    @change="toggleRememberRule(row.rowNumber)"
                  />
                  <small>{{ t('transactionRules.rememberRule') }}</small>
                </label>
              </div>
              <strong class="statement-row__amount monet-number">
                {{ row.type === 'EXPENSE' ? '−' : '+' }}{{ money(row.amount, row.currency) }}
              </strong>
            </li>
          </ul>

          <div v-if="preview.closingBalance" class="monet-panel monet-stack">
            <label class="monet-check">
              <input v-model="applyClosingBalance" type="checkbox" :disabled="committing" />
              <span>
                {{
                  t('statementImport.applyClosingBalance', {
                    date: preview.closingBalance.date,
                    balance: money(preview.closingBalance.bankBalance),
                  })
                }}
              </span>
            </label>
            <small class="monet-muted monet-number">
              {{ t('balance.ledgerBalance') }}: {{ money(preview.closingBalance.ledgerBalance) }}
            </small>
          </div>
        </template>

        <footer class="monet-form__footer">
          <button type="button" class="monet-button" :disabled="loading || committing" @click="emit('closed')">{{ t('common.cancel') }}</button>
          <button
            type="button"
            class="monet-button monet-button--primary"
            :disabled="!canCommit || loading || committing"
            :aria-busy="committing"
            @click="commit"
          >
            {{ t('statementImport.confirmImport', { count: chosenRows.length }) }}
          </button>
        </footer>
      </template>
    </div>
  </UiDialog>
</template>

<style scoped>
.statement-file { display: grid; gap: 0.35rem; font-weight: 500; }
.statement-summary { margin: 0; }
.statement-rows { list-style: none; padding: 0; margin: 0; max-height: 22rem; overflow-y: auto; border-block: 1px solid var(--monet-divider); }
.statement-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 0.75rem; align-items: start; padding: 0.625rem 0.25rem; border-block-end: 1px solid var(--monet-divider); }
.statement-row:last-child { border-block-end: none; }
.statement-row--matched, .statement-row--skipped { opacity: 0.72; }
.statement-row__check { display: inline-flex; align-items: center; gap: 0.5rem; white-space: nowrap; }
.statement-row__body { display: grid; gap: 0.35rem; min-width: 0; }
.statement-row__amount { white-space: nowrap; }
</style>
