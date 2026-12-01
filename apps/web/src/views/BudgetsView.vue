<script setup lang="ts">
import { ChevronDown, ChevronRight, Plus } from '@lucide/vue'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  BUDGET_CADENCES,
  createBudget,
  deleteBudget,
  fetchBudgetAverages,
  fetchBudgets,
  fetchBudgetsOverview,
  updateBudget,
  type BudgetAveragesResponse,
  type BudgetCadence,
  type BudgetDeleteScope,
  type BudgetItem,
  type BudgetPeriodResponse,
  type BudgetsOverviewResponse,
  type CreateBudgetPayload,
  type UpdateBudgetPayload,
} from '@/api/budgets'
import type { Category } from '@/api/types'
import BudgetEditorDialog, {
  type BudgetEditorPrefill,
} from '@/components/budgets/BudgetEditorDialog.vue'
import BudgetPeriodBar from '@/components/budgets/BudgetPeriodBar.vue'
import BudgetRow from '@/components/budgets/BudgetRow.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import {
  currentBudgetPeriod,
  formatBudgetPeriodLabel,
  suggestBudgetLimit,
} from '@/utils/budgetPeriods'
import { categoryName, categoryPaths } from '@/utils/categories'
import { errorText } from '@/utils/errors'
import { formatMoney, moneyCents } from '@/utils/money'

type TabKey = 'OVERVIEW' | BudgetCadence
type SortKey = 'pct' | 'remaining' | 'limit' | 'name'

const { t, locale } = useI18n()

const tab = ref<TabKey>('MONTHLY')
const periods = reactive<Record<BudgetCadence, string>>({
  DAILY: currentBudgetPeriod('DAILY'),
  WEEKLY: currentBudgetPeriod('WEEKLY'),
  MONTHLY: currentBudgetPeriod('MONTHLY'),
  YEARLY: currentBudgetPeriod('YEARLY'),
})

const sortBy = ref<SortKey>('pct')
const attentionOnly = ref(false)
const unbudgetedOpen = ref(true)

const periodData = ref<BudgetPeriodResponse | null>(null)
const overviewData = ref<BudgetsOverviewResponse | null>(null)
const averages = ref<BudgetAveragesResponse | null>(null)
const categories = ref<Category[]>([])

const loading = ref(false)
const error = ref('')
const categoriesError = ref('')

const editorOpen = ref(false)
const editing = ref<BudgetItem | null>(null)
const editorPrefill = ref<BudgetEditorPrefill | null>(null)
const deleting = ref<BudgetItem | null>(null)
const deleteScope = ref<BudgetDeleteScope>('FORWARD')
const saving = ref(false)
const formError = ref('')

let requestToken = 0

const money = (value: string) => formatMoney(value, 'EUR', locale.value)

const categoryPathMap = computed(() => {
  const map = new Map<string, string>()
  for (const item of categoryPaths(categories.value, locale.value)) {
    map.set(item.value, item.title)
  }
  return map
})

const sortChoices = computed<{ value: SortKey; title: string }[]>(() => [
  { value: 'pct', title: t('budgets.sort.pct') },
  { value: 'remaining', title: t('budgets.sort.remaining') },
  { value: 'limit', title: t('budgets.sort.limit') },
  { value: 'name', title: t('budgets.sort.name') },
])

const activeCadence = computed<BudgetCadence | null>(() =>
  tab.value === 'OVERVIEW' ? null : tab.value,
)

const activePeriodModel = computed({
  get: () => (activeCadence.value ? periods[activeCadence.value] : ''),
  set: (value: string) => {
    if (activeCadence.value) periods[activeCadence.value] = value
  },
})

function budgetTitle(item: BudgetItem): string {
  if (item.categoryId === null) return t('budgets.overallTitle')
  const full = categoryPathMap.value.get(item.categoryId)
  if (full) {
    return item.category?.deletedAt ? t('categories.deleted', { name: full }) : full
  }
  if (!item.category) return t('common.none')
  const translated = categoryName(item.category, locale.value)
  return item.category.deletedAt ? t('categories.deleted', { name: translated }) : translated
}

function unbudgetedTitle(categoryId: string, cat: { nameEn: string; nameSk: string }): string {
  return categoryPathMap.value.get(categoryId) ?? categoryName(cat, locale.value)
}

function sortAndFilter(items: BudgetItem[]): BudgetItem[] {
  const filtered = attentionOnly.value
    ? items.filter((item) => item.status !== 'ON_TRACK')
    : items
  const list = [...filtered]
  list.sort((a, b) => {
    if (sortBy.value === 'pct') {
      return Number(b.utilizationPct) - Number(a.utilizationPct)
    }
    if (sortBy.value === 'remaining') {
      const ca = moneyCents(a.remainingEur) ?? 0n
      const cb = moneyCents(b.remainingEur) ?? 0n
      return ca < cb ? -1 : ca > cb ? 1 : 0
    }
    if (sortBy.value === 'limit') {
      const ca = moneyCents(a.limitEur) ?? 0n
      const cb = moneyCents(b.limitEur) ?? 0n
      return cb < ca ? -1 : cb > ca ? 1 : 0
    }
    return budgetTitle(a).localeCompare(budgetTitle(b), locale.value)
  })
  return list
}

const visibleCategoryItems = computed(() =>
  periodData.value ? sortAndFilter(periodData.value.items) : [],
)

const overviewGroups = computed(() => {
  if (!overviewData.value) return []
  return BUDGET_CADENCES.map((cadence) => {
    const group = overviewData.value!.cadences[cadence]
    const overallMatches =
      group.overall && (!attentionOnly.value || group.overall.status !== 'ON_TRACK')
        ? group.overall
        : null
    const items = sortAndFilter(group.items)
    return { cadence, group, overall: overallMatches, items }
  }).filter((entry) => entry.overall || entry.items.length > 0)
})

const overviewTotals = computed(() => {
  if (!overviewData.value) {
    return { total: 0, recurring: 0, oneTime: 0, onTrack: 0, nearLimit: 0, overBudget: 0 }
  }
  let total = 0
  let recurring = 0
  let oneTime = 0
  let onTrack = 0
  let nearLimit = 0
  let overBudget = 0
  for (const cadence of BUDGET_CADENCES) {
    const group = overviewData.value.cadences[cadence]
    const all = [...(group.overall ? [group.overall] : []), ...group.items]
    for (const item of all) {
      total += 1
      if (item.isRecurring) recurring += 1
      else oneTime += 1
      if (item.status === 'OVER_BUDGET') overBudget += 1
      else if (item.status === 'NEAR_LIMIT') nearLimit += 1
      else onTrack += 1
    }
  }
  return { total, recurring, oneTime, onTrack, nearLimit, overBudget }
})

const periodSpentPct = computed(() => {
  const summary = periodData.value?.summary
  if (!summary) return 0
  const limit = moneyCents(summary.budgetedEur) ?? 0n
  const spent = moneyCents(summary.spentEur) ?? 0n
  if (limit <= 0n) return 0
  return Number((spent * 100n + limit / 2n) / limit)
})

const periodRemainingNegative = computed(() =>
  Boolean(periodData.value?.summary.remainingEur.startsWith('-')),
)

const periodRemainingAbs = computed(() => {
  const rem = periodData.value?.summary.remainingEur ?? '0.00'
  return rem.startsWith('-') ? rem.slice(1) : rem
})

const tabCounts = computed<Record<TabKey, number | null>>(() => {
  if (overviewData.value) {
    const countFor = (c: BudgetCadence) => {
      const g = overviewData.value!.cadences[c]
      return g.items.length + (g.overall ? 1 : 0)
    }
    const daily = countFor('DAILY')
    const weekly = countFor('WEEKLY')
    const monthly = countFor('MONTHLY')
    const yearly = countFor('YEARLY')
    return {
      OVERVIEW: daily + weekly + monthly + yearly,
      DAILY: daily,
      WEEKLY: weekly,
      MONTHLY: monthly,
      YEARLY: yearly,
    }
  }
  return {
    OVERVIEW: null,
    DAILY: tab.value === 'DAILY' && periodData.value ? periodData.value.items.length + (periodData.value.overall ? 1 : 0) : null,
    WEEKLY: tab.value === 'WEEKLY' && periodData.value ? periodData.value.items.length + (periodData.value.overall ? 1 : 0) : null,
    MONTHLY: tab.value === 'MONTHLY' && periodData.value ? periodData.value.items.length + (periodData.value.overall ? 1 : 0) : null,
    YEARLY: tab.value === 'YEARLY' && periodData.value ? periodData.value.items.length + (periodData.value.overall ? 1 : 0) : null,
  }
})

async function loadActive(): Promise<void> {
  const token = ++requestToken
  loading.value = true
  error.value = ''
  try {
    if (tab.value === 'OVERVIEW') {
      const result = await fetchBudgetsOverview()
      if (token === requestToken) overviewData.value = result
    } else {
      const cadence = tab.value
      const result = await fetchBudgets(cadence, periods[cadence])
      if (token === requestToken) {
        periodData.value = result
        periods[cadence] = result.period
      }
    }
  } catch (cause) {
    if (token === requestToken) error.value = errorText(cause, t)
  } finally {
    if (token === requestToken) loading.value = false
  }
}

async function loadMeta(): Promise<void> {
  categoriesError.value = ''
  try {
    const [cats, avgs] = await Promise.all([
      api<Category[]>('GET', '/categories'),
      fetchBudgetAverages().catch(() => null),
    ])
    categories.value = cats
    averages.value = avgs
  } catch (cause) {
    categoriesError.value = errorText(cause, t)
  }
}

function openCreate(prefill?: Partial<BudgetEditorPrefill>): void {
  const cadence = prefill?.cadence ?? activeCadence.value ?? 'MONTHLY'
  editing.value = null
  editorPrefill.value = {
    cadence,
    period: prefill?.period ?? periods[cadence],
    categoryId: prefill?.categoryId ?? null,
    limitEur: prefill?.limitEur,
    scope: prefill?.scope ?? 'CATEGORY',
  }
  formError.value = ''
  editorOpen.value = true
}

function openEdit(item: BudgetItem): void {
  editing.value = item
  editorPrefill.value = null
  formError.value = ''
  editorOpen.value = true
}

function openDelete(item: BudgetItem): void {
  deleting.value = item
  deleteScope.value = item.isRecurring ? 'FORWARD' : 'ALL'
  formError.value = ''
}

async function mutate(action: () => Promise<unknown>, close: () => void): Promise<void> {
  if (saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await action()
    // Refresh active tab (and invalidate cached overview if on a cadence tab)
    if (tab.value !== 'OVERVIEW') overviewData.value = null
    await loadActive()
    close()
  } catch (cause) {
    formError.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

async function handleCreate(payload: CreateBudgetPayload): Promise<void> {
  await mutate(
    async () => {
      await createBudget(payload)
      if (tab.value !== 'OVERVIEW' && tab.value !== payload.cadence) {
        tab.value = payload.cadence
      }
      periods[payload.cadence] = payload.period
    },
    () => {
      editorOpen.value = false
    },
  )
}

async function handleUpdate(id: string, payload: UpdateBudgetPayload): Promise<void> {
  await mutate(
    () => updateBudget(id, payload),
    () => {
      editorOpen.value = false
    },
  )
}

async function confirmRemove(): Promise<void> {
  const target = deleting.value
  if (!target) return
  await mutate(
    () =>
      deleteBudget(target.id, target.updatedAt, {
        scope: target.isRecurring ? deleteScope.value : 'ALL',
        period: target.isRecurring && deleteScope.value === 'FORWARD' ? target.period : undefined,
      }),
    () => {
      deleting.value = null
    },
  )
}

watch([tab, () => (activeCadence.value ? periods[activeCadence.value] : '')], () => {
  void loadActive()
})

onMounted(() => {
  void loadActive()
  void loadMeta()
})
</script>

<template>
  <section class="monet-workspace monet-stack">
    <header class="monet-actions monet-between">
      <div class="monet-stack monet-tight">
        <h1>{{ t('nav.budgets') }}</h1>
        <p class="monet-muted monet-small">{{ t('budgets.subtitle') }}</p>
      </div>
      <button
        type="button"
        class="monet-button monet-button--primary"
        :disabled="saving"
        @click="openCreate()"
      >
        <Plus :size="18" aria-hidden="true" />
        {{ t('budgets.add') }}
      </button>
    </header>

    <!-- Cadence Tabs -->
    <nav class="monet-tabs" role="tablist" :aria-label="t('budgets.cadence')">
      <button
        v-for="key in (['OVERVIEW', ...BUDGET_CADENCES] as TabKey[])"
        :key="key"
        type="button"
        role="tab"
        class="monet-button"
        :aria-selected="tab === key"
        @click="tab = key"
      >
        <span>{{ key === 'OVERVIEW' ? t('budgets.allActive') : t(`budgets.cadences.${key}`) }}</span>
        <span v-if="tabCounts[key] !== null" class="tab-count monet-number">
          {{ tabCounts[key] }}
        </span>
      </button>
    </nav>

    <!-- Controls Row -->
    <div class="monet-actions monet-between budgets-toolbar">
      <BudgetPeriodBar
        v-if="activeCadence"
        v-model="activePeriodModel"
        :cadence="activeCadence"
        :disabled="loading || saving"
      />
      <p v-else-if="overviewData" class="monet-muted monet-small monet-number">
        {{ t('budgets.overviewAsOf', { date: overviewData.asOf }) }}
      </p>
      <span v-else aria-hidden="true"></span>

      <div class="monet-actions budgets-filters">
        <button
          type="button"
          class="monet-button"
          :aria-pressed="attentionOnly"
          @click="attentionOnly = !attentionOnly"
        >
          {{ t('budgets.attentionOnly') }}
        </button>
        <div class="budgets-sort">
          <UiSelect v-model="sortBy" :label="t('budgets.sortLabel')" :items="sortChoices" />
        </div>
      </div>
    </div>

    <div v-if="error" class="monet-notice monet-notice--error" role="alert">
      {{ error }}
      <button type="button" class="monet-button monet-button--quiet" @click="loadActive">
        {{ t('common.reload') }}
      </button>
    </div>
    <div v-if="categoriesError" class="monet-notice monet-notice--error" role="alert">
      {{ categoriesError }}
      <button type="button" class="monet-button monet-button--quiet" @click="loadMeta">
        {{ t('common.reload') }}
      </button>
    </div>

    <progress v-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>

    <!-- OVERVIEW TAB -->
    <template v-if="tab === 'OVERVIEW' && overviewData">
      <dl class="budgets-kpis">
        <div class="monet-panel">
          <dt class="monet-muted monet-small">{{ t('budgets.kpi.activeSchedules') }}</dt>
          <dd class="kpi-value monet-number">{{ overviewTotals.total }}</dd>
          <dd class="monet-muted monet-small monet-number">
            {{
              t('budgets.kpi.scheduleBreakdown', {
                recurring: overviewTotals.recurring,
                oneTime: overviewTotals.oneTime,
              })
            }}
          </dd>
        </div>
        <div class="monet-panel">
          <dt class="monet-muted monet-small">{{ t('budgets.status.ON_TRACK') }}</dt>
          <dd class="kpi-value kpi-value--success monet-number">{{ overviewTotals.onTrack }}</dd>
          <dd class="monet-muted monet-small">{{ t('budgets.kpi.withinPace') }}</dd>
        </div>
        <div class="monet-panel">
          <dt class="monet-muted monet-small">{{ t('budgets.status.NEAR_LIMIT') }}</dt>
          <dd
            class="kpi-value monet-number"
            :class="{ 'kpi-value--warning': overviewTotals.nearLimit > 0 }"
          >
            {{ overviewTotals.nearLimit }}
          </dd>
          <dd class="monet-muted monet-small">{{ t('budgets.kpi.nearLimitHint') }}</dd>
        </div>
        <div class="monet-panel">
          <dt class="monet-muted monet-small">{{ t('budgets.status.OVER_BUDGET') }}</dt>
          <dd
            class="kpi-value monet-number"
            :class="{ 'monet-error': overviewTotals.overBudget > 0 }"
          >
            {{ overviewTotals.overBudget }}
          </dd>
          <dd class="monet-muted monet-small">{{ t('budgets.kpi.overBudgetHint') }}</dd>
        </div>
      </dl>

      <div v-if="overviewGroups.length" class="monet-stack">
        <section
          v-for="entry in overviewGroups"
          :key="entry.cadence"
          class="budget-group"
        >
          <header class="budget-group__head">
            <div class="monet-actions">
              <h2>{{ t(`budgets.cadences.${entry.cadence}`) }}</h2>
              <span class="monet-muted monet-small monet-number">
                {{ formatBudgetPeriodLabel(entry.cadence, entry.group.period, locale) }}
              </span>
            </div>
            <span class="monet-muted monet-small monet-number">
              {{
                t('budgets.paceShort', {
                  elapsed: entry.group.pace.elapsedDays,
                  total: entry.group.pace.totalDays,
                  pct: entry.group.pace.elapsedPct,
                })
              }}
            </span>
          </header>
          <div class="budget-group__rows">
            <BudgetRow
              v-if="entry.overall"
              :item="entry.overall"
              :title="budgetTitle(entry.overall)"
              :from="entry.group.from"
              :to="entry.group.to"
              :pace="entry.group.pace"
              :disabled="loading || saving"
              featured
              @edit="openEdit"
              @remove="openDelete"
            />
            <BudgetRow
              v-for="item in entry.items"
              :key="item.id"
              :item="item"
              :title="budgetTitle(item)"
              :from="entry.group.from"
              :to="entry.group.to"
              :pace="entry.group.pace"
              :disabled="loading || saving"
              @edit="openEdit"
              @remove="openDelete"
            />
          </div>
        </section>
      </div>
      <div v-else class="monet-panel monet-muted">
        {{ t(attentionOnly ? 'budgets.emptyAttention' : 'budgets.emptyOverview') }}
      </div>
    </template>

    <!-- SINGLE CADENCE TAB -->
    <template v-else-if="activeCadence && periodData">
      <!-- Overall Household Budget Banner -->
      <section v-if="periodData.overall" class="monet-stack monet-tight">
        <BudgetRow
          :item="periodData.overall"
          :title="budgetTitle(periodData.overall)"
          :from="periodData.from"
          :to="periodData.to"
          :pace="periodData.pace"
          :disabled="loading || saving"
          featured
          @edit="openEdit"
          @remove="openDelete"
        />
      </section>
      <div v-else class="monet-panel overall-cta">
        <div>
          <strong>{{ t('budgets.overallTitle') }}</strong>
          <p class="monet-muted monet-small monet-number">
            {{ t('budgets.overallSpentPrompt', { spent: money(periodData.householdSpentEur) }) }}
          </p>
        </div>
        <button
          type="button"
          class="monet-button"
          :disabled="loading || saving"
          @click="
            openCreate({
              cadence: activeCadence,
              period: periodData.period,
              categoryId: null,
              scope: 'OVERALL',
              limitEur: suggestBudgetLimit(periodData.householdSpentEur),
            })
          "
        >
          <Plus :size="16" aria-hidden="true" />
          {{ t('budgets.setOverall') }}
        </button>
      </div>

      <!-- Summary KPI Strip -->
      <dl class="budgets-kpis">
        <div class="monet-panel">
          <dt class="monet-muted monet-small">{{ t('budgets.kpi.totalBudgeted') }}</dt>
          <dd class="kpi-value monet-number">{{ money(periodData.summary.budgetedEur) }}</dd>
          <dd class="monet-muted monet-small">
            {{ t('budgets.kpi.categoriesCount', { count: periodData.summary.totalCount }) }}
          </dd>
        </div>
        <div class="monet-panel">
          <dt class="monet-muted monet-small">{{ t('budgets.kpi.spentSoFar') }}</dt>
          <dd class="kpi-value monet-number">{{ money(periodData.summary.spentEur) }}</dd>
          <dd class="monet-muted monet-small monet-number">
            {{ t('budgets.kpi.percentOfLimit', { pct: periodSpentPct }) }}
          </dd>
        </div>
        <div class="monet-panel">
          <dt class="monet-muted monet-small">
            {{ t(periodRemainingNegative ? 'budgets.kpi.overTotal' : 'budgets.remaining') }}
          </dt>
          <dd
            class="kpi-value monet-number"
            :class="periodRemainingNegative ? 'monet-error' : 'kpi-value--success'"
          >
            {{ money(periodRemainingAbs) }}
          </dd>
          <dd class="monet-muted monet-small monet-number">
            {{
              t('budgets.paceShort', {
                elapsed: periodData.pace.elapsedDays,
                total: periodData.pace.totalDays,
                pct: periodData.pace.elapsedPct,
              })
            }}
          </dd>
        </div>
        <div class="monet-panel">
          <dt class="monet-muted monet-small">{{ t('budgets.kpi.health') }}</dt>
          <dd class="kpi-value monet-number">
            {{ periodData.summary.onTrackCount }} / {{ periodData.summary.totalCount }}
          </dd>
          <dd class="monet-small monet-number">
            <span :class="{ 'monet-error': periodData.summary.overBudgetCount > 0 }">
              {{ t('budgets.kpi.overCount', { count: periodData.summary.overBudgetCount }) }}
            </span>
            <span class="monet-muted"> · </span>
            <span :class="{ 'kpi-value--warning': periodData.summary.nearLimitCount > 0 }">
              {{ t('budgets.kpi.nearCount', { count: periodData.summary.nearLimitCount }) }}
            </span>
          </dd>
        </div>
      </dl>

      <!-- Pace Legend -->
      <div class="budgets-legend monet-small monet-muted">
        <span class="legend-item">
          <i class="legend-swatch legend-swatch--success" aria-hidden="true"></i>
          {{ t('budgets.status.ON_TRACK') }}
        </span>
        <span class="legend-item">
          <i class="legend-swatch legend-swatch--warning" aria-hidden="true"></i>
          {{ t('budgets.status.NEAR_LIMIT') }}
        </span>
        <span class="legend-item">
          <i class="legend-swatch legend-swatch--error" aria-hidden="true"></i>
          {{ t('budgets.status.OVER_BUDGET') }}
        </span>
        <span class="legend-item">
          <i class="legend-tick" aria-hidden="true"></i>
          {{ t('budgets.paceMarkerLegend') }}
        </span>
      </div>

      <!-- Category Budgets List -->
      <div v-if="visibleCategoryItems.length" class="budget-list">
        <BudgetRow
          v-for="item in visibleCategoryItems"
          :key="item.id"
          :item="item"
          :title="budgetTitle(item)"
          :from="periodData.from"
          :to="periodData.to"
          :pace="periodData.pace"
          :disabled="loading || saving"
          @edit="openEdit"
          @remove="openDelete"
        />
      </div>
      <div v-else class="monet-panel monet-muted">
        {{
          t(
            attentionOnly
              ? 'budgets.emptyAttention'
              : categories.length
                ? 'budgets.emptyForPeriod'
                : 'budgets.noCategories',
          )
        }}
      </div>

      <!-- Unbudgeted Spending Discovery -->
      <section v-if="periodData.unbudgeted.length" class="unbudgeted-panel">
        <button
          type="button"
          class="unbudgeted-panel__toggle"
          :aria-expanded="unbudgetedOpen"
          @click="unbudgetedOpen = !unbudgetedOpen"
        >
          <span class="monet-actions">
            <ChevronDown v-if="unbudgetedOpen" :size="18" aria-hidden="true" />
            <ChevronRight v-else :size="18" aria-hidden="true" />
            <strong>{{ t('budgets.unbudgetedHeading') }}</strong>
            <span class="monet-muted monet-small monet-number">
              ({{ periodData.unbudgeted.length }})
            </span>
          </span>
        </button>
        <ul v-if="unbudgetedOpen" class="monet-list unbudgeted-panel__list">
          <li v-for="row in periodData.unbudgeted" :key="row.categoryId" class="unbudgeted-row">
            <div class="monet-stack monet-tight">
              <span class="monet-strong">{{ unbudgetedTitle(row.categoryId, row.category) }}</span>
              <span class="monet-muted monet-small monet-number">
                {{ t('budgets.spentAmount', { amount: money(row.spentEur) }) }}
              </span>
            </div>
            <button
              type="button"
              class="monet-button"
              :disabled="loading || saving"
              @click="
                openCreate({
                  cadence: activeCadence,
                  period: periodData.period,
                  categoryId: row.categoryId,
                  scope: 'CATEGORY',
                  limitEur: suggestBudgetLimit(row.spentEur),
                })
              "
            >
              <Plus :size="16" aria-hidden="true" />
              {{ t('budgets.setBudget') }}
            </button>
          </li>
        </ul>
      </section>
    </template>

    <!-- Create / Edit Dialog -->
    <BudgetEditorDialog
      v-model="editorOpen"
      :editing="editing"
      :prefill="editorPrefill"
      :categories="categories"
      :averages="averages"
      :saving="saving"
      :form-error="formError"
      @create="handleCreate"
      @update="handleUpdate"
    />

    <!-- Delete / Stop Confirmation Dialog -->
    <UiDialog
      :model-value="Boolean(deleting)"
      :title="t(deleting?.isOverride ? 'budgets.revertOverrideTitle' : 'common.delete')"
      placement="editor"
      :busy="saving"
      @update:model-value="!$event && (deleting = null)"
    >
      <div v-if="deleting" class="monet-stack">
        <p v-if="deleting.isOverride && deleting.recurringLimitEur">
          {{
            t('budgets.revertOverrideConfirm', {
              name: budgetTitle(deleting),
              usual: money(deleting.recurringLimitEur),
            })
          }}
        </p>
        <p v-else>
          {{ t('budgets.removeConfirm', { name: budgetTitle(deleting) }) }}
        </p>

        <fieldset v-if="deleting.isRecurring" class="monet-options delete-scope">
          <legend>{{ t('budgets.removeScope') }}</legend>
          <label class="monet-check">
            <input v-model="deleteScope" type="radio" value="FORWARD" :disabled="saving" />
            <span>
              {{
                t('budgets.removeScopeForward', {
                  period: formatBudgetPeriodLabel(deleting.cadence, deleting.period, locale),
                })
              }}
            </span>
          </label>
          <label class="monet-check">
            <input v-model="deleteScope" type="radio" value="ALL" :disabled="saving" />
            <span>{{ t('budgets.removeScopeAll') }}</span>
          </label>
        </fieldset>

        <div v-if="formError" class="monet-notice monet-notice--error" role="alert">
          {{ formError }}
        </div>

        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button type="button" class="monet-button" :disabled="saving" @click="deleting = null">
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="monet-button monet-button--danger"
            :aria-busy="saving"
            :disabled="saving"
            @click="confirmRemove"
          >
            {{ t(deleting.isOverride ? 'budgets.revertOverrideAction' : 'common.delete') }}
          </button>
        </footer>
      </div>
    </UiDialog>
  </section>
</template>

<style scoped>
.tab-count {
  padding: 0.0625rem 0.375rem;
  border: 1px solid var(--monet-divider);
  background: var(--monet-surface);
  font-size: 0.75rem;
}
.budgets-toolbar {
  align-items: flex-end;
}
.budgets-filters {
  align-items: flex-end;
}
.budgets-sort {
  min-width: 12rem;
}
.budgets-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 11.5rem), 1fr));
  gap: 0.75rem;
}
.budgets-kpis > div {
  display: grid;
  gap: 0.25rem;
}
.kpi-value {
  font-size: clamp(1.25rem, 2.2vw, 1.5rem);
  font-weight: 700;
  line-height: 1.2;
}
.kpi-value--success {
  color: var(--monet-success);
}
.kpi-value--warning {
  color: var(--monet-warning);
}
.overall-cta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.budgets-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  align-items: center;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
}
.legend-swatch {
  display: inline-block;
  width: 0.625rem;
  height: 0.625rem;
}
.legend-swatch--success {
  background: var(--monet-success);
}
.legend-swatch--warning {
  background: var(--monet-warning);
}
.legend-swatch--error {
  background: var(--monet-error);
}
.legend-tick {
  display: inline-block;
  width: 2px;
  height: 0.875rem;
  background: var(--monet-text);
}
.budget-list,
.budget-group {
  border: 1px solid var(--monet-divider);
  background: var(--monet-surface);
}
.budget-list > :deep(* + *),
.budget-group__rows > :deep(* + *) {
  border-block-start: 1px solid var(--monet-divider);
}
.budget-group__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.625rem 1rem;
  background: var(--monet-rail);
  border-block-end: 1px solid var(--monet-divider);
}
.unbudgeted-panel {
  border: 1px solid var(--monet-divider);
  background: var(--monet-surface);
}
.unbudgeted-panel__toggle {
  display: flex;
  width: 100%;
  min-height: var(--monet-touch);
  align-items: center;
  justify-content: space-between;
  padding: 0.625rem 1rem;
  background: var(--monet-rail);
  text-align: start;
}
.unbudgeted-panel__list {
  border: 0;
  border-block-start: 1px solid var(--monet-divider);
}
.unbudgeted-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1rem;
}
.delete-scope {
  flex-direction: column;
  align-items: flex-start;
  padding-block: 0.375rem;
}
</style>
