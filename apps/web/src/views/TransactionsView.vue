<script setup lang="ts">
import { listIncomeSources, type IncomeSource } from '@/api/incomeSources'
import { listAccountPaymentInstruments, type PaymentInstrument } from '@/api/paymentInstruments'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Plus, SlidersHorizontal, Trash2 } from '@lucide/vue'
import { ApiError, api, apiCsv } from '@/api/client'
import {
  CURRENCIES,
  type Account,
  type Category,
  type ConversionMode,
  type EventOption,
  type ExchangeRateQuote,
  type Page,
  type Person,
  type Receipt,
  type TagLabel,
  type Transaction,
  type TransactionSource,
  type TransactionType,
  type TransactionTemplate,
  type TransferDestination,
} from '@/api/types'
import LedgerAmount from '@/components/LedgerAmount.vue'
import LedgerFilters from '@/components/LedgerFilters.vue'
import LedgerList from '@/components/LedgerList.vue'
import StatementImportDialog from '@/components/StatementImportDialog.vue'
import UnbookedReceiptsPanel from '@/components/UnbookedReceiptsPanel.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiMultiPicker from '@/components/ui/UiMultiPicker.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useAuthStore } from '@/stores/auth'
import { devicePreference, rememberOnDevice } from '@/utils/devicePreferences'
import { categoryPaths } from '@/utils/categories'
import { errorText } from '@/utils/errors'
import { formatMoney, todayIso, toApiAmount } from '@/utils/money'
import {
  buildPayload,
  effectiveCurrency,
  needsAccountAmount,
  needsToAmount,
  newIdempotencyKey,
  type TransactionForm,
} from '@/utils/transactionForm'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const TYPES: TransactionType[] = ['EXPENSE', 'INCOME', 'TRANSFER']
const SOURCES: TransactionSource[] = ['RECEIPT', 'MANUAL']
const MODES: ConversionMode[] = ['BANK', 'MANUAL', 'ECB']

const accounts = ref<Account[]>([])
const activeAccounts = computed(() => accounts.value.filter((account) => !account.archived && account.access === 'WRITE'))
const destinations = ref<TransferDestination[]>([])
const categories = ref<Category[]>([])
const persons = ref<Person[]>([])
const events = ref<EventOption[]>([])
const tags = ref<TagLabel[]>([])
const items = ref<Transaction[]>([])
const total = ref(0)
const unbookedCount = ref<number | null>(null)
const pageSize = 25
const loading = ref(false)
const loadingOptions = ref(true)
const error = ref('')
const exporting = ref(false)
const filtersOpen = ref(false)
let listRequest = 0

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const queryString = (key: string) => typeof route.query[key] === 'string' ? route.query[key] as string : ''
const queryId = (key: string) => uuid.test(queryString(key)) ? queryString(key) : null
const queryDate = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(queryString(key)) ? queryString(key) : ''
const activeTab = computed<'ledger' | 'unbooked'>(() => route.query.tab === 'unbooked' ? 'unbooked' : 'ledger')
const page = computed(() => {
  const parsed = Number(queryString('page'))
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1
})
const ascending = computed(() => route.query.order === 'asc')
const filterType = computed(() => TYPES.find((type) => type === route.query.type) ?? null)
const filterSource = computed(() => SOURCES.find((source) => source === route.query.source) ?? null)
const filterAccount = computed(() => queryId('accountId'))
const filterCategory = computed(() => queryId('categoryId'))
const filterFrom = computed(() => queryDate('from'))
const filterTo = computed(() => queryDate('to'))
const filterDeleted = computed(() => route.query.includeDeleted === 'true')
const filterImpact = computed<'CHANGED' | 'RECORD_ONLY' | null>(() => {
  const value = route.query.balanceImpact
  return value === 'CHANGED' || value === 'RECORD_ONLY' ? value : null
})
const detailId = computed(() => queryId('entry'))
const detail = ref<Transaction | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
let detailRequest = 0

function switchTab(tab: 'ledger' | 'unbooked'): void {
  if (activeTab.value === tab) return
  void router.replace({ query: tab === 'unbooked' ? { tab: 'unbooked' } : {} })
}

async function loadUnbookedCount(): Promise<void> {
  try {
    const res = await api<Page<Receipt>>('GET', '/receipts?unbooked=true&page=1&pageSize=1')
    unbookedCount.value = res.total
  } catch {
    // Keep the tab usable even if the unbooked count cannot load.
  }
}

function setFilter(key: string, value: string | null) {
  void router.replace({ query: { ...route.query, [key]: value || undefined, page: undefined } })
}

function setPage(value: number) {
  void router.push({ query: { ...route.query, page: value > 1 ? String(value) : undefined } })
}

const dialog = ref(false)
const affectsBalance = ref(true)
const step = ref(1)
const entryForm = ref<HTMLFormElement | null>(null)
const more = ref(false)
const changeDate = ref(false)
const enterShop = ref(false)
const shop = ref('')
const templateName = ref('')
const templates = ref<TransactionTemplate[]>([])
const savingTemplate = ref(false)
const templateSaved = ref('')
const managingTemplates = ref(false)
interface Defaults {
  accountId: string | null
  recent: string[]
  shops: Record<string, string>
}
const preferenceKey = `monet.transactions.defaults.${auth.user?.id}`
const defaults = ref(devicePreference<Defaults>(preferenceKey, { accountId: null, recent: [], shops: {} }))
const shopKey = computed(() => `shop:${shop.value?.trim().toLowerCase().replace(/\s+/g, ' ')}`)
const editing = ref<Transaction | null>(null)
const saving = ref(false)
const formError = ref('')
let idempotencyKey = ''
const form = ref<TransactionForm>(emptyForm())
const eventId = ref<string | null>(null)
const tagIds = ref<string[]>([])
const preview = ref<{ query: string; rate: ExchangeRateQuote } | null>(null)
const previewVersion = ref(0)
const previewLoading = ref(false)
const previewError = ref('')

const deleting = ref<Transaction | null>(null)
const panelOpen = computed(() => Boolean(dialog.value || deleting.value || detailId.value))
const panelTitle = computed(() => {
  if (deleting.value) return t('common.delete')
  if (!dialog.value) return t('transactions.viewEntry')
  return t(editing.value?.receiptId ? 'tags.editAssignments' : editing.value ? 'transactions.editTitle' : 'transactions.new')
})
const impactChoices = computed(() => [{ title: t('common.yes'), value: true }, { title: t('balance.recordOnly'), value: false }])

function rememberedAccount(): string | null {
  return activeAccounts.value.find((account) => account.id === defaults.value.accountId)?.id ?? activeAccounts.value[0]?.id ?? null
}

function emptyForm(type: TransactionType = 'EXPENSE'): TransactionForm {
  return {
    type,
    accountId: rememberedAccount(),
    toAccountId: null,
    amount: '',
    currency: null,
    occurredOn: todayIso(),
    accountAmount: '',
    conversionMode: 'BANK',
    exchangeRate: '',
    amountEur: '',
    toAmount: '',
    categoryId: null,
    beneficiaryId: null,
    description: '',
  }
}

const fromAccount = computed(() => accounts.value.find((a) => a.id === form.value.accountId))
const toAccount = computed(() => targetChoices.value.find((a) => a.id === form.value.toAccountId))
const sourceChoices = computed(() => accounts.value.filter((account) => account.access === 'WRITE' && (!account.archived || account.id === editing.value?.accountId)))
const targetChoices = computed(() => [
  ...destinations.value,
  ...accounts.value.filter((account) => account.archived && account.id === editing.value?.toAccountId),
].filter((account) => account.id !== form.value.accountId))
watch(fromAccount, (account) => {
  if (!editing.value) affectsBalance.value = account?.defaultAffectsBalance ?? true
}, { flush: 'sync' })
const incomeSourceId = ref<string | null>(null)
const incomeSources = ref<IncomeSource[]>([])
const sourcesLoading = ref(false)
const sourcesError = ref('')
const reloadSources = ref(0)
const sourceAccount = computed(() => dialog.value && form.value.type === 'INCOME' ? form.value.accountId : null)
const incomeSourceChoices = computed(() => incomeSources.value
  .filter((source) => !source.archivedAt || (source.id === editing.value?.incomeSourceId && source.accountId === editing.value.accountId))
  .map((source) => ({ value: source.id, title: source.archivedAt ? `${source.label} · ${t('accounts.archived')}` : source.label })))
const chosenIncomeSource = computed(() => incomeSourceChoices.value.find(({ value }) => value === incomeSourceId.value))

watch([sourceAccount, reloadSources], async ([id], _previous, cleanup) => {
  incomeSources.value = []
  sourcesError.value = ''
  sourcesLoading.value = Boolean(id)
  if (!id) return
  let active = true
  cleanup(() => { active = false })
  try {
    const result = await listIncomeSources(id)
    if (!active) return
    incomeSources.value = result.items
    if (incomeSourceId.value && !chosenIncomeSource.value) incomeSourceId.value = null
  } catch (cause) {
    if (active) sourcesError.value = errorText(cause, t)
  } finally {
    if (active) sourcesLoading.value = false
  }
})

function setEntryAccount(id: string | null) {
  if (id !== form.value.accountId) {
    incomeSourceId.value = null
    paymentInstrumentId.value = null
  }
  form.value.accountId = id
}

function setEntryType(type: TransactionType) {
  if (type !== form.value.type) {
    incomeSourceId.value = null
    paymentInstrumentId.value = null
    payerPersonId.value = null
  }
  form.value.type = type
}

function incomeAssignment() {
  if (form.value.type !== 'INCOME') return {}
  if (incomeSourceId.value || editing.value?.incomeSourceId) return { incomeSourceId: incomeSourceId.value }
  return {}
}

const paymentInstrumentId = ref<string | null>(null)
const payerPersonId = ref<string | null>(null)
const paymentInstruments = ref<PaymentInstrument[]>([])
const cardsLoading = ref(false)
const cardsError = ref('')
const reloadCards = ref(0)
const cardAccount = computed(() => dialog.value && form.value.type === 'EXPENSE' ? form.value.accountId : null)
const cardChoices = computed(() => paymentInstruments.value
  .filter((card) => !card.archivedAt || (card.id === editing.value?.paymentInstrumentId && card.accountId === editing.value.accountId))
  .map((card) => ({ value: card.id, title: card.archivedAt ? `${card.label} · ${t('accounts.archived')}` : card.label })))
const chosenCard = computed(() => cardChoices.value.find(({ value }) => value === paymentInstrumentId.value))
const payerChoices = computed(() => [
  ...persons.value.map((person) => ({ title: person.name, value: person.id })),
  ...(editing.value?.payerPersonId && editing.value.payerName && !persons.value.some(({ id }) => id === editing.value?.payerPersonId)
    ? [{ title: editing.value.payerName, value: editing.value.payerPersonId }]
    : []),
])

watch([cardAccount, reloadCards], async ([id], _previous, cleanup) => {
  paymentInstruments.value = []
  cardsError.value = ''
  cardsLoading.value = Boolean(id)
  if (!id) return
  let active = true
  cleanup(() => { active = false })
  try {
    const result = await listAccountPaymentInstruments(id)
    if (!active) return
    paymentInstruments.value = result.items
    if (paymentInstrumentId.value && !chosenCard.value) paymentInstrumentId.value = null
  } catch (cause) {
    if (active) cardsError.value = errorText(cause, t)
  } finally {
    if (active) cardsLoading.value = false
  }
})

function selectPaymentCard(id: string | null) {
  paymentInstrumentId.value = id
  const card = paymentInstruments.value.find((item) => item.id === id)
  if (card && card.holderPersonIds.length === 1 && !payerPersonId.value) {
    payerPersonId.value = card.holderPersonIds[0] ?? null
  }
}

function expensePaymentAssignment() {
  if (form.value.type !== 'EXPENSE') return {}
  return {
    ...(paymentInstrumentId.value || editing.value?.paymentInstrumentId ? { paymentInstrumentId: paymentInstrumentId.value } : {}),
    ...(payerPersonId.value || editing.value?.payerPersonId ? { payerPersonId: payerPersonId.value } : {}),
  }
}

const showAccountAmount = computed(() => needsAccountAmount(form.value, fromAccount.value))
const isTransfer = computed(() => form.value.type === 'TRANSFER')
const showToAmount = computed(() => isTransfer.value && Boolean(toAccount.value)
  && (!toAccount.value?.currency || needsToAmount(form.value, fromAccount.value, toAccount.value) || Boolean(form.value.toAmount)))
const bookingCurrency = computed(() => effectiveCurrency(form.value, fromAccount.value))
const showConversion = computed(() => Boolean(bookingCurrency.value && bookingCurrency.value !== 'EUR'))
const showEcb = computed(() => showConversion.value && form.value.conversionMode === 'ECB')
const previewQuery = computed(() => {
  if (!dialog.value || !showEcb.value || !bookingCurrency.value || !/^\d{4}-\d{2}-\d{2}$/.test(form.value.occurredOn)) return ''
  const query = new URLSearchParams({ currency: bookingCurrency.value, date: form.value.occurredOn })
  const amount = toApiAmount(form.value.amount)
  if (amount) query.set('amount', amount)
  if (editing.value) query.set('transactionId', editing.value.id)
  return query.toString()
})
const rate = computed(() => preview.value?.query === previewQuery.value ? preview.value.rate : null)

watch([previewQuery, previewVersion], ([query], _previous, onCleanup) => {
  preview.value = null
  previewError.value = ''
  previewLoading.value = Boolean(query)
  if (!query) return
  let current = true
  const timer = setTimeout(async () => {
    try {
      const result = await api<ExchangeRateQuote>('GET', `/exchange-rates?${query}`)
      if (current) preview.value = { query, rate: result }
    } catch (e) {
      if (current) previewError.value = errorText(e, t)
    } finally {
      if (current) previewLoading.value = false
    }
  }, 200)
  onCleanup(() => {
    current = false
    clearTimeout(timer)
  })
})

const categoryItems = computed(() => categoryPaths(categories.value, locale.value).map((item) => ({
  ...item,
  title: item.deleted ? t('categories.deleted', { name: item.title }) : item.title,
})))
const editableCategories = computed(() => categoryItems.value.filter((item) => !item.deleted || item.value === editing.value?.categoryId))

const recentCategories = computed(() => defaults.value.recent.flatMap((id) => editableCategories.value.filter(({ value }) => value === id)))
const applicableTemplates = computed(() => templates.value.filter((template) =>
  sourceChoices.value.some((account) => account.id === template.accountId),
))
const canAdvance = computed(() => step.value === 1
  ? Boolean(toApiAmount(form.value.amount ?? '') && form.value.occurredOn)
  : Boolean(fromAccount.value && (!isTransfer.value || (toAccount.value && toAccount.value.id !== fromAccount.value.id &&
    (!needsToAmount(form.value, fromAccount.value, toAccount.value) || toApiAmount(form.value.toAmount ?? ''))))),
)

watch(step, () => {
  entryForm.value?.querySelector<HTMLElement>('[data-step-focus], [data-step-fields] input:not(:disabled)')?.focus()
}, { flush: 'post' })

function nextStep(): void {
  if (!canAdvance.value) return
  step.value++
  if (step.value === 3 && (showConversion.value || showAccountAmount.value)) more.value = true
}

function suggestShopCategory(): void {
  const categoryId = defaults.value.shops[shopKey.value]
  if (categoryId && !form.value.categoryId && editableCategories.value.some(({ value }) => value === categoryId)) {
    form.value.categoryId = categoryId
  }
}

function applyTemplate(template: TransactionTemplate): void {
  const amount = form.value.amount
  const occurredOn = form.value.occurredOn
  form.value = {
    ...emptyForm(template.type), amount, occurredOn,
    accountId: template.accountId,
    categoryId: editableCategories.value.find(({ value }) => value === template.categoryId)?.value ?? null,
    beneficiaryId: persons.value.find(({ id }) => id === template.beneficiaryId)?.id ?? null,
    description: template.description ?? '',
  }
  incomeSourceId.value = template.incomeSourceId ?? null
  paymentInstrumentId.value = template.paymentInstrumentId ?? null
  payerPersonId.value = persons.value.find(({ id }) => id === template.payerPersonId)?.id ?? null
  if (template.incomeSourceId && sourceAccount.value === template.accountId) reloadSources.value++
  if (template.paymentInstrumentId && cardAccount.value === template.accountId) reloadCards.value++
}

async function saveTemplate(): Promise<void> {
  if (!form.value.accountId || !templateName.value?.trim() || savingTemplate.value || isTransfer.value) return
  formError.value = ''
  savingTemplate.value = true
  try {
    const saved = await api<TransactionTemplate>('POST', '/transactions/templates', {
      name: templateName.value, type: form.value.type, accountId: form.value.accountId,
      ...incomeAssignment(), ...expensePaymentAssignment(),
      categoryId: form.value.categoryId, beneficiaryId: form.value.beneficiaryId, description: form.value.description,
    })
    templates.value = [...templates.value, saved]
    templateName.value = ''
    templateSaved.value = t('transactions.templateSaved')
  } catch (e) {
    if (e instanceof ApiError && e.code === 'INVALID_INCOME_SOURCE') {
      reloadSources.value++
      step.value = 2
    }
    if (e instanceof ApiError && e.code === 'INVALID_PAYMENT_INSTRUMENT') {
      reloadCards.value++
      step.value = 2
    }
    formError.value = errorText(e, t)
  } finally {
    savingTemplate.value = false
  }
}

async function removeTemplate(template: TransactionTemplate): Promise<void> {
  if (savingTemplate.value) return
  savingTemplate.value = true
  try {
    await api('DELETE', `/transactions/templates/${template.id}`)
    templates.value = templates.value.filter(({ id }) => id !== template.id)
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    savingTemplate.value = false
  }
}

function rememberTransaction(): void {
  const { accountId, categoryId } = form.value
  const category = isTransfer.value ? null : categoryId
  defaults.value = {
    accountId,
    recent: category ? [category, ...defaults.value.recent.filter((id) => id !== category)].slice(0, 5) : defaults.value.recent,
    shops: category && shop.value?.trim() ? {
      ...Object.fromEntries(Object.entries(defaults.value.shops).filter(([key]) => key !== shopKey.value).slice(-49)),
      [shopKey.value]: category,
    } : defaults.value.shops,
  }
  rememberOnDevice(preferenceKey, defaults.value)
}

const accountFor = (id: string | null): Account | undefined => accounts.value.find((a) => a.id === id)
const accountName = (id: string | null): string => accountFor(id)?.name ?? t('common.none')
const categoryName = (id: string | null): string => categoryItems.value.find((c) => c.value === id)?.title ?? t('common.none')

function accountLabel(entry: Transaction): string {
  if (entry.redacted) {
    const side = entry.accountName ?? accountName(entry.accountId)
    const other = t('transactions.privateAccount')
    return entry.direction === 'IN' ? `${other} → ${side}` : `${side} → ${other}`
  }
  return entry.type === 'TRANSFER' ? `${accountName(entry.accountId)} → ${accountName(entry.toAccountId)}` : accountName(entry.accountId)
}

const categoryLabel = (entry: Transaction) => entry.type === 'TRANSFER' ? t('transactions.type.TRANSFER') : categoryName(entry.categoryId)
const filterOptions = computed(() => ({
  accounts: accounts.value.map(({ id, name }) => ({ value: id, title: name })),
  categories: categoryItems.value,
  types: TYPES,
  type: filterType.value, source: filterSource.value, account: filterAccount.value, category: filterCategory.value,
  from: filterFrom.value, to: filterTo.value, deleted: filterDeleted.value, impact: filterImpact.value,
}))
const filterActions = {
  'update:type': (value: string | null) => setFilter('type', value),
  'update:source': (value: string | null) => setFilter('source', value),
  'update:account': (value: string | null) => setFilter('accountId', value),
  'update:category': (value: string | null) => setFilter('categoryId', value),
  'update:from': (value: string) => setFilter('from', value),
  'update:to': (value: string) => setFilter('to', value),
  'update:deleted': (value: boolean) => setFilter('includeDeleted', value ? 'true' : null),
  'update:impact': (value: string | null) => setFilter('balanceImpact', value),
}
const activeFilters = computed(() => [
  filterType.value && t(`transactions.type.${filterType.value}`),
  filterSource.value && t(`transactions.source.${filterSource.value}`),
  filterAccount.value && accountName(filterAccount.value),
  filterCategory.value && categoryName(filterCategory.value),
  filterFrom.value && `${t('transactions.filterFrom')} ${filterFrom.value}`,
  filterTo.value && `${t('transactions.filterTo')} ${filterTo.value}`,
  filterDeleted.value && t('transactions.showDeleted'),
  filterImpact.value && t(`balance.${filterImpact.value}`),
].filter(Boolean))

function openDetail(entry: Transaction): void {
  if (loading.value) return
  if (entry.receiptId && !entry.redacted) {
    void router.push({ name: 'receipt', params: { id: entry.receiptId }, query: { ...route.query } })
    return
  }
  detail.value = entry
  void router.push({ query: { ...route.query, entry: entry.id }, state: { ledgerEntry: entry.id } })
}

function closeDetail(): void {
  if (window.history.state?.ledgerEntry === detailId.value) router.back()
  else void router.replace({ query: { ...route.query, entry: undefined } })
}

function closePanel(): void {
  if (deleting.value) deleting.value = null
  else if (dialog.value) dialog.value = false
  else closeDetail()
}

async function loadDetail(): Promise<void> {
  const request = ++detailRequest
  const id = detailId.value
  detailError.value = ''
  detailLoading.value = Boolean(id)
  if (detail.value?.id !== id) detail.value = null
  if (!id) return
  try {
    const entry = await api<Transaction>('GET', `/transactions/${id}`)
    if (request === detailRequest) detail.value = entry
  } catch (e) {
    if (request === detailRequest) {
      detail.value = null
      detailError.value = errorText(e, t)
    }
  } finally {
    if (request === detailRequest) detailLoading.value = false
  }
}

watch(detailId, () => void loadDetail(), { immediate: true })
async function loadBase(): Promise<void> {
  try {
    const [a, c, p, eventOptions, tagOptions, templateOptions, transferTargets] = await Promise.all([
      api<Account[]>('GET', '/accounts?includeArchived=true&minimumAccess=READ'),
      api<Category[]>('GET', '/categories?includeDeleted=true'),
      api<Person[]>('GET', '/persons'),
      api<EventOption[]>('GET', '/events/options'),
      api<TagLabel[]>('GET', '/tags'),
      api<TransactionTemplate[]>('GET', '/transactions/templates'),
      api<TransferDestination[]>('GET', '/accounts/transfer-destinations'),
    ])
    accounts.value = a
    categories.value = c
    persons.value = p.filter((x) => x.isActive)
    events.value = eventOptions
    tags.value = tagOptions
    templates.value = templateOptions
    destinations.value = transferTargets
    if (dialog.value && !editing.value && !form.value.accountId) form.value.accountId = rememberedAccount()
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    loadingOptions.value = false
  }
}

const listQuery = computed(() => {
  const q = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize) })
  if (filterType.value) q.set('type', filterType.value)
  if (filterSource.value) q.set('source', filterSource.value)
  if (filterAccount.value) q.set('accountId', filterAccount.value)
  if (filterCategory.value) q.set('categoryId', filterCategory.value)
  if (filterFrom.value) q.set('from', filterFrom.value)
  if (filterTo.value) q.set('to', filterTo.value)
  if (filterDeleted.value) q.set('includeDeleted', 'true')
  if (filterImpact.value) q.set('balanceImpact', filterImpact.value)
  if (ascending.value) q.set('order', 'asc')
  return q.toString()
})

async function exportLedger(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  try {
    const blob = await apiCsv(`/transactions/export?${listQuery.value}`)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'monet-transactions.csv'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    exporting.value = false
  }
}

async function loadList(): Promise<void> {
  const request = ++listRequest
  loading.value = true
  error.value = ''
  const requestedPage = page.value
  try {
    const res = await api<Page<Transaction>>('GET', `/transactions?${listQuery.value}`)
    if (request !== listRequest) return
    items.value = res.items
    total.value = res.total
    const lastPage = Math.max(1, Math.ceil(res.total / pageSize))
    if (requestedPage > lastPage) await router.replace({ query: { ...route.query, page: lastPage > 1 ? String(lastPage) : undefined } })
  } catch (e) {
    if (request === listRequest) {
      items.value = []
      total.value = 0
      error.value = errorText(e, t)
    }
  } finally {
    if (request === listRequest) loading.value = false
  }
}

watch([activeTab, listQuery], ([tab]) => {
  if (tab === 'ledger') void loadList()
}, { immediate: true })

function openNew(): void {
  step.value = 1
  more.value = false
  enterShop.value = false
  changeDate.value = false
  shop.value = ''
  templateName.value = ''
  templateSaved.value = ''
  managingTemplates.value = false
  editing.value = null
  incomeSourceId.value = null
  paymentInstrumentId.value = null
  payerPersonId.value = null
  form.value = emptyForm()
  affectsBalance.value = fromAccount.value?.defaultAffectsBalance ?? true
  eventId.value = null
  tagIds.value = []
  formError.value = ''
  idempotencyKey = newIdempotencyKey()
  dialog.value = true
}

watch(() => route.query.new, (value) => {
  if (route.name === 'transactions' && value === '1') {
    openNew()
    void router.replace({ query: { ...route.query, tab: undefined, new: undefined } })
  }
}, { immediate: true })

function openEdit(tx: Transaction): void {
  editing.value = tx
  incomeSourceId.value = tx.incomeSourceId ?? null
  paymentInstrumentId.value = tx.paymentInstrumentId ?? null
  payerPersonId.value = tx.payerPersonId ?? null
  affectsBalance.value = tx.affectsBalance ?? true
  eventId.value = tx.eventId
  tagIds.value = tx.tags.map(({ id }) => id)
  const target = accounts.value.find((a) => a.id === tx.toAccountId)
  form.value = {
    type: tx.type,
    accountId: tx.accountId,
    toAccountId: tx.toAccountId,
    amount: tx.amount,
    currency: tx.currency,
    occurredOn: tx.occurredOn,
    accountAmount: tx.currency === accounts.value.find((a) => a.id === tx.accountId)?.currency ? '' : tx.accountAmount,
    conversionMode: tx.conversionMode ?? 'BANK',
    exchangeRate: tx.exchangeRate ?? '',
    amountEur: tx.conversionMode === 'MANUAL' ? tx.amountEur : '',
    toAmount: tx.toAmount && (tx.toAmount !== tx.amount || target?.currency !== tx.currency) ? tx.toAmount : '',
    categoryId: tx.categoryId,
    beneficiaryId: tx.beneficiaryId,
    description: tx.description ?? '',
  }
  formError.value = ''
  dialog.value = true
}

async function save(): Promise<void> {
  if (saving.value) return
  const current = editing.value
  let payload: Record<string, unknown> = { tagIds: tagIds.value }
  if (!current?.receiptId) {
    if (showEcb.value && !rate.value?.amountEur) return
    const built = buildPayload(form.value, accounts.value, targetChoices.value)
    if (!built.ok) {
      formError.value = t(built.error === 'pickAccount' || built.error === 'sameAccount' ? `transactions.${built.error}` : 'errors.VALIDATION_FAILED')
      return
    }
    if (showEcb.value && rate.value) built.payload.expectedRateDate = rate.value.rateDate
    payload = {
      ...built.payload,
      ...payload,
      ...incomeAssignment(),
      ...expensePaymentAssignment(),
      eventId: eventId.value,
      affectsBalance: affectsBalance.value,
    }
  }
  saving.value = true
  formError.value = ''
  try {
    if (current) {
      const path = current.receiptId ? `/tags/assignments/TRANSACTION/${current.id}` : `/transactions/${current.id}`
      await api('PUT', path, { ...payload, updatedAt: current.updatedAt })
    } else {
      await api('POST', `/transactions/${form.value.type.toLowerCase()}`, payload, { 'Idempotency-Key': idempotencyKey })
      rememberTransaction()
    }
    dialog.value = false
    await Promise.all([loadList(), loadBase(), loadDetail()])
  } catch (e) {
    if (e instanceof ApiError && e.code === 'ECB_RATE_CHANGED') previewVersion.value++
    if (e instanceof ApiError && e.code === 'RECEIVED_AMOUNT_REQUIRED') step.value = 2
    if (e instanceof ApiError && e.code === 'INVALID_INCOME_SOURCE') {
      reloadSources.value++
      step.value = 2
    }
    if (e instanceof ApiError && e.code === 'INVALID_PAYMENT_INSTRUMENT') {
      reloadCards.value++
      step.value = 2
    }
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

async function confirmDelete(): Promise<void> {
  const tx = deleting.value
  if (!tx || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await api('DELETE', `/transactions/${tx.id}`)
    deleting.value = null
    if (detailId.value === tx.id) closeDetail()
    await Promise.all([loadList(), loadBase()])
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

const statementImportOpen = ref(false)
async function onStatementImported(): Promise<void> {
  await Promise.all([loadList(), loadBase(), loadUnbookedCount()])
}
onMounted(() => {
  void loadBase()
  void loadUnbookedCount()
})
</script>

<template>
  <section class="monet-workspace ledger-screen">
    <header class="monet-toolbar">
      <h1>{{ t('transactions.title') }}</h1>
      <div v-if="activeTab === 'ledger'" class="monet-actions">
        <button type="button" class="monet-button" :disabled="!activeAccounts.length" @click="statementImportOpen = true">
          {{ t('statementImport.button') }}
        </button>
        <button type="button" class="monet-button" :disabled="exporting" :aria-busy="exporting" @click="exportLedger">
          {{ t('reporting.export') }}
        </button>
        <button type="button" class="monet-button monet-button--primary" :disabled="!activeAccounts.length" @click="openNew">
          <Plus :size="18" aria-hidden="true" />{{ t('transactions.new') }}
        </button>
      </div>
      <div v-else class="monet-actions">
        <RouterLink class="monet-button" :to="{ name: 'receipt-batch' }">{{ t('receipts.batch.title') }}</RouterLink>
        <RouterLink class="monet-button monet-button--primary" :to="{ name: 'upload' }">
          <Plus :size="18" aria-hidden="true" />{{ t('receipts.import') }}
        </RouterLink>
      </div>
    </header>

    <div class="monet-tabs" role="tablist" :aria-label="t('transactions.title')">
      <button type="button" role="tab" class="monet-button monet-button--quiet"
        :aria-selected="activeTab === 'ledger'" @click="switchTab('ledger')">
        {{ t('transactions.ledgerTab') }}
      </button>
      <button type="button" role="tab" class="monet-button monet-button--quiet"
        :aria-selected="activeTab === 'unbooked'" @click="switchTab('unbooked')">
        {{ t('transactions.unbookedTab') }}
        <span v-if="unbookedCount" class="tab-count monet-number">{{ unbookedCount }}</span>
      </button>
    </div>

    <StatementImportDialog
      v-if="statementImportOpen"
      :accounts="accounts"
      @closed="statementImportOpen = false"
      @imported="onStatementImported"
    />

    <template v-if="activeTab === 'ledger'">
      <div v-if="!activeAccounts.length && !loadingOptions && !error" class="monet-notice ledger-no-account">
        <span>{{ t('transactions.noAccounts') }}</span>
        <RouterLink class="monet-button" :to="{ name: 'accounts' }">{{ t('transactions.noAccountsLink') }}</RouterLink>
      </div>
      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

      <LedgerFilters class="ledger-desktop-filters" v-bind="filterOptions" v-on="filterActions" />
      <div class="ledger-phone-filters">
        <UiDialog v-model="filtersOpen" :title="t('transactions.filters')" placement="editor">
          <template #trigger>
            <button type="button" class="monet-button">
              <SlidersHorizontal :size="18" aria-hidden="true" />{{ t('transactions.filters') }}
            </button>
          </template>
          <LedgerFilters v-bind="filterOptions" v-on="filterActions" />
        </UiDialog>
        <p v-if="activeFilters.length" class="monet-muted">{{ activeFilters.join(' · ') }}</p>
      </div>

      <LedgerList :items="items" :total="total" :page="page" :page-size="pageSize" :ascending="ascending" :loading="loading"
        :account-for="accountFor" :account-label="accountLabel" :category-label="categoryLabel" @select="openDetail" @page="setPage"
        @sort="setFilter('order', ascending ? null : 'asc')" />
    </template>
    <UnbookedReceiptsPanel v-else @count="unbookedCount = $event" />
  </section>

  <UiDialog :model-value="panelOpen" :title="panelTitle" placement="editor" :busy="saving" @update:model-value="closePanel">
    <div v-if="deleting" class="monet-form">
      <p>{{ t('transactions.deleteConfirm') }}</p>
      <p v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</p>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="saving" @click="closePanel">{{ t('common.cancel') }}</button>
        <button type="button" class="monet-button monet-button--danger" :disabled="saving" :aria-busy="saving" @click="confirmDelete">
          {{ t('common.delete') }}
        </button>
      </footer>
    </div>
    <form v-else-if="dialog" ref="entryForm" class="monet-form" @submit.prevent="editing || step === 3 ? save() : nextStep()">
      <p v-if="!editing" class="monet-muted monet-number" aria-live="polite">{{ t('transactions.stepOf', { step }) }}</p>
      <template v-if="!editing?.receiptId">
        <div v-if="!editing && step === 1" class="monet-stack" data-step-fields>
          <div v-if="applicableTemplates.length" class="monet-actions">
            <button v-for="template in applicableTemplates" :key="template.id" type="button" class="monet-button"
              @click="applyTemplate(template)">{{ template.name }}</button>
          </div>
          <UiSelect :model-value="form.type" @update:model-value="setEntryType" :label="t('transactions.filterType')"
            :items="TYPES.map((value) => ({ value, title: t('transactions.type.' + value) }))" />
          <UiInput v-model="form.amount" :label="t('transactions.amount')" inputmode="decimal" autofocus />
          <button v-if="!changeDate && form.occurredOn === todayIso()" type="button" class="monet-button"
            @click="changeDate = true">{{ t('transactions.today') }}</button>
          <UiInput v-else v-model="form.occurredOn" :label="t('transactions.date')" type="date" />
        </div>
        <div v-if="editing || step === 2" class="monet-stack" data-step-fields>
          <UiPicker :model-value="form.accountId" @update:model-value="setEntryAccount" :label="t(isTransfer ? 'transactions.fromAccount' : 'transactions.account')"
            :items="sourceChoices.map((account) => ({ title: account.name + ' (' + account.currency + ')', value: account.id }))"
            :disabled="!sourceChoices.length" />
          <template v-if="form.type === 'INCOME' && form.accountId">
            <UiSelect v-model="incomeSourceId" :label="t('incomeSources.source')" :items="incomeSourceChoices"
              :empty="t('reporting.unassignedIncome')" :disabled="sourcesLoading || Boolean(sourcesError)" />
            <p v-if="sourcesLoading" class="monet-muted" role="status">{{ t('common.loading') }}</p>
            <div v-if="sourcesError" class="monet-notice monet-notice--error">
              <p role="alert">{{ sourcesError }}</p>
              <button type="button" class="monet-button" @click="reloadSources++">{{ t('common.reload') }}</button>
            </div>
          </template>
          <template v-if="form.type === 'EXPENSE' && form.accountId">
            <UiSelect v-if="cardChoices.length" :model-value="paymentInstrumentId" @update:model-value="selectPaymentCard"
              :label="t('paymentInstruments.card')" :items="cardChoices"
              :empty="t('paymentInstruments.directAccount')" :disabled="cardsLoading || Boolean(cardsError)" />
            <p v-if="cardsLoading" class="monet-muted" role="status">{{ t('common.loading') }}</p>
            <div v-if="cardsError" class="monet-notice monet-notice--error">
              <p role="alert">{{ cardsError }}</p>
              <button type="button" class="monet-button" @click="reloadCards++">{{ t('common.reload') }}</button>
            </div>
          </template>
          <template v-if="isTransfer">
            <UiPicker v-model="form.toAccountId" :label="t('transactions.toAccount')"
              :items="targetChoices.map((account) => ({
                title: account.currency ? account.name + ' (' + account.currency + ')' : account.name ?? t('transactions.privateAccount'),
                value: account.id,
              }))" :disabled="!targetChoices.length" />
            <UiInput v-if="showToAmount" v-model="form.toAmount" :label="t('transactions.toAmount') + (toAccount?.currency ? ' (' + toAccount.currency + ')' : '')"
              inputmode="decimal" />
          </template>
          <template v-else>
            <button v-if="!editing && !enterShop" type="button" class="monet-button" @click="enterShop = true">{{ t('transactions.enterShop') }}</button>
            <UiInput v-if="!editing && enterShop" v-model="shop" :label="t('transactions.shop')" maxlength="100" @blur="suggestShopCategory" />
            <div v-if="!editing && recentCategories.length" class="monet-actions">
              <button v-for="category in recentCategories" :key="category.value" type="button" class="monet-button"
                :aria-pressed="form.categoryId === category.value" @click="form.categoryId = category.value">{{ category.title }}</button>
            </div>
            <UiPicker v-model="form.categoryId" :label="t('transactions.category')" :items="editableCategories" clearable />
          </template>
        </div>

        <div v-if="editing || step === 3" class="monet-stack">
          <div v-if="editing" class="monet-form__grid">
            <UiInput v-model="form.amount" :label="t('transactions.amount')" inputmode="decimal" />
            <UiInput v-model="form.occurredOn" :label="t('transactions.date')" type="date" />
          </div>
          <p v-else class="monet-number entry-review" tabindex="-1" data-step-focus>{{ [
            formatMoney(form.amount.replace(',', '.'), bookingCurrency ?? 'EUR', locale),
            fromAccount?.name, chosenCard?.title,
            isTransfer ? toAccount?.name : form.categoryId ? categoryName(form.categoryId) : null,
            chosenIncomeSource?.title,
            form.occurredOn,
          ].filter(Boolean).join(' · ') }}</p>
          <button v-if="!editing" type="button" class="monet-button" :aria-expanded="more" @click="more = !more">{{ t('shell.more') }}</button>
          <template v-if="editing || more">
            <UiSelect v-if="!isTransfer" v-model="form.currency" :label="t('transactions.currency')"
              :items="CURRENCIES.map((value) => ({ title: value, value }))" :empty="fromAccount?.currency ?? t('common.none')" />
            <UiInput v-if="showAccountAmount" v-model="form.accountAmount"
              :label="t('transactions.accountAmount') + ' (' + fromAccount?.currency + ')'" inputmode="decimal" />
            <template v-if="showConversion">
              <UiSelect v-model="form.conversionMode" :label="t('transactions.conversionMode')"
                :items="MODES.map((value) => ({ title: t('transactions.conversion.' + value), value }))" />
              <UiInput v-if="form.conversionMode === 'BANK'" v-model="form.exchangeRate"
                :label="t('transactions.exchangeRate') + ' (' + bookingCurrency + '/EUR)'"
                :hint="t('transactions.exchangeRateHint')" inputmode="decimal" />
              <UiInput v-else-if="form.conversionMode === 'MANUAL'" v-model="form.amountEur" :label="t('transactions.amountEur')" inputmode="decimal" />
              <div v-else class="monet-notice" aria-live="polite">
                <p v-if="previewLoading">{{ t('common.loading') }}</p>
                <p v-else-if="previewError" class="monet-notice--warning">{{ previewError }}</p>
                <template v-else-if="rate">
                  <p>{{ t('transactions.ecbQuote', { rate: rate.rate, currency: bookingCurrency }) }}</p>
                  <p v-if="rate.amountEur">{{ t('transactions.amountEur') }} · {{ formatMoney(rate.amountEur, 'EUR', locale) }}</p>
                  <small>{{ t(rate.estimated ? 'transactions.estimatedRate' : 'transactions.rateDate', { date: rate.rateDate }) }}</small>
                </template>
              </div>
            </template>
            <UiPicker v-if="form.type === 'EXPENSE'" v-model="payerPersonId" :label="t('paymentInstruments.payer')"
              :items="payerChoices" clearable :placeholder="t('paymentInstruments.unknownPayer')" />
            <UiPicker v-if="!isTransfer" v-model="form.beneficiaryId" :label="t('transactions.beneficiary')"
              :items="persons.map((person) => ({ title: person.name, value: person.id }))" clearable :placeholder="t('common.household')" />
            <UiInput v-model="form.description" :label="t('transactions.description')" maxlength="500" />
            <UiPicker v-model="eventId" :label="t('events.assignment')" :items="events.map(({ name, id }) => ({ title: name, value: id }))" clearable />
            <UiMultiPicker v-model="tagIds" :label="t('nav.tags')" :items="tags" />
            <UiSelect v-model="affectsBalance" :label="t('balance.change')" :items="impactChoices" />
            <template v-if="!editing && !isTransfer">
              <UiInput v-model="templateName" :label="t('transactions.templateName')" maxlength="100" />
              <div class="monet-actions">
                <button type="button" class="monet-button" :aria-busy="savingTemplate"
                  :disabled="savingTemplate || !templateName.trim() || !form.accountId || (sourcesLoading && Boolean(incomeSourceId)) || (cardsLoading && Boolean(paymentInstrumentId))" @click="saveTemplate">{{ t('transactions.saveTemplate') }}</button>
                <button v-if="applicableTemplates.length" type="button" class="monet-button" :aria-expanded="managingTemplates"
                  @click="managingTemplates = !managingTemplates">{{ t('transactions.manageTemplates') }}</button>
              </div>
              <p v-if="templateSaved" role="status">{{ templateSaved }}</p>
              <ul v-if="managingTemplates" class="monet-stack" role="list">
                <li v-for="template in applicableTemplates" :key="template.id" class="monet-toolbar">
                  {{ template.name }}
                  <button type="button" class="monet-icon-button monet-button--danger" :aria-label="t('common.delete') + ' ' + template.name"
                    :disabled="savingTemplate" @click="removeTemplate(template)"><Trash2 :size="18" aria-hidden="true" /></button>
                </li>
              </ul>
            </template>
          </template>
        </div>
      </template>
      <UiMultiPicker v-else v-model="tagIds" :label="t('nav.tags')" :items="tags" />

      <p v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</p>
      <footer class="monet-form__footer">
        <button v-if="!editing && step > 1" type="button" class="monet-button" :disabled="saving" @click="step--">{{ t('transactions.back') }}</button>
        <button type="button" class="monet-button" :disabled="saving" @click="closePanel">{{ t('common.cancel') }}</button>
        <button v-if="!editing && step < 3" type="submit" class="monet-button monet-button--primary" :disabled="!canAdvance">{{ t('transactions.next') }}</button>
        <button v-else type="submit" class="monet-button monet-button--primary" :aria-busy="saving"
          :disabled="saving || (sourcesLoading && Boolean(incomeSourceId)) || (cardsLoading && Boolean(paymentInstrumentId)) || (!editing?.receiptId && showEcb && !rate?.amountEur)">{{ t('common.save') }}</button>
      </footer>
    </form>
    <div v-else class="monet-stack">
      <p v-if="detailLoading && !detail" class="monet-notice" role="status">{{ t('common.loading') }}</p>
      <p v-if="detailError" class="monet-notice monet-notice--error" role="alert">{{ detailError }}</p>
      <template v-if="detail">
        <LedgerAmount class="entry-review" :entry="detail" :account-currency="accountFor(detail.accountId)?.currency"
          :destination-currency="accountFor(detail.toAccountId)?.currency" />
        <dl class="entry-facts">
          <dt>{{ t('transactions.date') }}</dt><dd class="monet-number">{{ detail.occurredOn }}</dd>
          <dt>{{ t('transactions.filterType') }}</dt><dd>{{ t('transactions.type.' + detail.type) }}</dd>
          <dt>{{ t('transactions.account') }}</dt><dd>{{ accountLabel(detail) }}</dd>
          <dt v-if="!detail.redacted && detail.paymentInstrumentLabel">{{ t('paymentInstruments.card') }}</dt>
          <dd v-if="!detail.redacted && detail.paymentInstrumentLabel">{{ detail.paymentInstrumentLabel }}</dd>
          <dt v-if="!detail.redacted && detail.payerName">{{ t('paymentInstruments.payer') }}</dt>
          <dd v-if="!detail.redacted && detail.payerName">{{ detail.payerName }}</dd>
          <dt>{{ t('balance.impact') }}</dt><dd>{{ t(detail.affectsBalance === false ? 'transactions.recordOnly' : 'balance.CHANGED') }}</dd>
          <template v-if="!detail.redacted">
            <dt v-if="detail.categoryId">{{ t('transactions.category') }}</dt><dd v-if="detail.categoryId">{{ categoryLabel(detail) }}</dd>
            <dt v-if="detail.description">{{ t('transactions.description') }}</dt><dd v-if="detail.description">{{ detail.description }}</dd>
            <dt v-if="detail.eventName">{{ t('events.assignment') }}</dt><dd v-if="detail.eventName">{{ detail.eventName }}</dd>
            <dt v-if="detail.tags?.length">{{ t('nav.tags') }}</dt><dd v-if="detail.tags?.length">{{ detail.tags.map(({ name }) => name).join(', ') }}</dd>
          </template>
        </dl>
        <p v-if="detail.deleted" class="monet-notice">{{ t('transactions.deleted') }}</p>
        <footer v-else-if="detail.canEdit || detail.canDelete || (detail.receiptId && !detail.redacted)" class="monet-form__footer">
          <RouterLink v-if="detail.receiptId && !detail.redacted" class="monet-button"
            :to="{ name: 'receipt', params: { id: detail.receiptId }, query: { ...route.query, entry: undefined } }">
            {{ t('inbox.viewReceipt') }}
          </RouterLink>
          <button v-if="detail.canEdit" type="button" class="monet-button monet-button--primary" :disabled="saving || detailLoading" @click="openEdit(detail)">
            {{ t(detail.receiptId ? 'tags.editAssignments' : 'common.edit') }}
          </button>
          <button v-if="detail.canEdit || detail.canDelete" type="button" class="monet-button monet-button--danger" :disabled="saving || detailLoading"
            @click="deleting = detail; formError = ''">{{ t('common.delete') }}</button>
        </footer>
      </template>
    </div>
  </UiDialog>
</template>

<style scoped>
.ledger-screen { display: grid; gap: 1rem; }
.ledger-screen .monet-toolbar { margin: 0; }
.tab-count {
  padding: 0.1rem 0.4rem;
  background: var(--monet-selection);
  color: var(--monet-text);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
.ledger-no-account { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem; }
.ledger-desktop-filters { border: 1px solid var(--monet-divider); padding: 0.875rem; background: var(--monet-rail); }
.ledger-phone-filters { display: none; }
.entry-review { font-size: 1.25rem; font-weight: 650; }
.entry-facts { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: 0.5rem 1rem; }
.entry-facts dt { color: var(--monet-muted); }
.entry-facts dd { margin: 0; }
.monet-actions [aria-pressed='true'] { border-color: var(--monet-accent); color: var(--monet-accent); }
@media (max-width: 959px) {
  .ledger-desktop-filters { display: none; }
  .ledger-phone-filters { display: grid; gap: 0.5rem; justify-items: start; }
}
</style>
