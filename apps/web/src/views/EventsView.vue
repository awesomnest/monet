<script setup lang="ts">
import { CalendarClock, Plus, Pencil, RefreshCw, Trash2 } from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type {
  EventDateRule,
  EventDetail,
  EventHistoricalItem,
  EventHistoricalItemsResponse,
  EventRecurrence,
  EventSummary,
  TagLabel,
  UpcomingEventSeries,
  UpcomingEventsResponse,
} from '@/api/types'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiMultiPicker from '@/components/ui/UiMultiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'
import { formatMoney, toApiSignedAmount } from '@/utils/money'

const { t, locale } = useI18n()
const events = ref<EventSummary[]>([])
const upcoming = ref<UpcomingEventSeries[]>([])
const tags = ref<TagLabel[]>([])
const loading = ref(false)
const error = ref('')
const notice = ref('')

const editing = ref<EventSummary | null>(null)
const editorOpen = ref(false)
const form = ref(eventForm())
const saving = ref(false)
const formError = ref('')
const deleting = ref<EventSummary | null>(null)
const preparingId = ref<string | null>(null)

const detailId = ref<string | null>(null)
const detail = ref<EventDetail | null>(null)
const historicalItems = ref<EventHistoricalItem[]>([])
const detailError = ref('')

const dateFormat = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeZone: 'UTC' }),
)
const dateText = (date: string | null) =>
  date ? dateFormat.value.format(new Date(date)) : t('common.none')
const euros = (amount: string | null) =>
  amount === null ? t('common.none') : formatMoney(amount, 'EUR', locale.value)

const recurrenceItems = computed(() => [
  { value: 'NONE' as EventRecurrence, title: t('events.recurrenceNone') },
  { value: 'YEARLY' as EventRecurrence, title: t('events.recurrenceYearly') },
  { value: 'MONTHLY' as EventRecurrence, title: t('events.recurrenceMonthly') },
])

const dateRuleItems = computed(() => [
  { value: 'FIXED_DATE' as EventDateRule, title: t('events.dateRuleFixed') },
  { value: 'EASTER' as EventDateRule, title: t('events.dateRuleEaster') },
])

function recurrenceBadge(event: EventSummary): string {
  if (event.recurrence === 'YEARLY') {
    if (event.dateRule === 'EASTER') return t('events.badgeYearlyEaster')
    if (event.recurrenceDay && event.recurrenceMonth) {
      return t('events.badgeYearlyFixed', { day: event.recurrenceDay, month: event.recurrenceMonth })
    }
    return t('events.recurrenceYearly')
  }
  if (event.recurrence === 'MONTHLY' && event.recurrenceDay) {
    return t('events.badgeMonthly', { day: event.recurrenceDay })
  }
  return ''
}

function eventForm(event?: EventSummary) {
  return {
    name: event?.name ?? '',
    description: event?.description ?? '',
    budget: event?.budget ?? '',
    startDate: event?.startDate ?? '',
    endDate: event?.endDate ?? '',
    recurrence: (event?.recurrence ?? 'NONE') as EventRecurrence,
    dateRule: (event?.dateRule ?? 'FIXED_DATE') as EventDateRule,
    recurrenceMonth: event?.recurrenceMonth != null ? String(event.recurrenceMonth) : '',
    recurrenceDay: event?.recurrenceDay != null ? String(event.recurrenceDay) : '',
    easterOffsetDays: event?.easterOffsetDays != null ? String(event.easterOffsetDays) : '0',
    leadDays: String(event?.leadDays ?? 30),
    tagIds: event?.tags.map(({ id }) => id) ?? [],
  }
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [list, labels, up] = await Promise.all([
      api<EventSummary[]>('GET', '/events'),
      api<TagLabel[]>('GET', '/tags'),
      api<UpcomingEventsResponse>('GET', '/events/upcoming').catch(() => ({ asOf: '', items: [] })),
    ])
    events.value = list
    tags.value = labels
    upcoming.value = up.items
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}

function openEditor(event?: EventSummary): void {
  editing.value = event ?? null
  form.value = eventForm(event)
  formError.value = ''
  editorOpen.value = true
}

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const num = Number.parseInt(trimmed, 10)
  return Number.isNaN(num) ? null : num
}

async function save(): Promise<void> {
  if (saving.value || !form.value.name.trim()) return
  const budget = toApiSignedAmount(form.value.budget)
  if (form.value.budget.trim() && (budget === null || budget.startsWith('-'))) {
    formError.value = t('events.invalidBudget')
    return
  }
  const fields = {
    name: form.value.name.trim(),
    description: form.value.description,
    budget,
    startDate: form.value.startDate || null,
    endDate: form.value.endDate || null,
    recurrence: form.value.recurrence,
    dateRule: form.value.recurrence === 'YEARLY' ? form.value.dateRule : 'FIXED_DATE',
    recurrenceMonth:
      form.value.recurrence === 'YEARLY' && form.value.dateRule === 'FIXED_DATE'
        ? parseOptionalInt(form.value.recurrenceMonth)
        : null,
    recurrenceDay:
      form.value.recurrence !== 'NONE' &&
      !(form.value.recurrence === 'YEARLY' && form.value.dateRule === 'EASTER')
        ? parseOptionalInt(form.value.recurrenceDay)
        : null,
    easterOffsetDays:
      form.value.recurrence === 'YEARLY' && form.value.dateRule === 'EASTER'
        ? (parseOptionalInt(form.value.easterOffsetDays) ?? 0)
        : null,
    leadDays: parseOptionalInt(form.value.leadDays) ?? 30,
    tagIds: form.value.tagIds,
  }
  saving.value = true
  formError.value = ''
  try {
    const event = editing.value
    if (event) await api('PUT', `/events/${event.id}`, { ...fields, updatedAt: event.updatedAt })
    else await api('POST', '/events', fields)
    await load()
    editorOpen.value = false
  } catch (cause) {
    formError.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

async function prepareNextOccurrence(sourceEventId: string): Promise<void> {
  if (preparingId.value) return
  preparingId.value = sourceEventId
  error.value = ''
  notice.value = ''
  try {
    const created = await api<EventSummary>('POST', `/events/${sourceEventId}/next-occurrence`, {})
    notice.value = t('events.nextCreated', { name: created.name })
    await load()
    await openDetails(created)
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    preparingId.value = null
  }
}

function confirmRemoval(event: EventSummary): void {
  formError.value = ''
  deleting.value = event
}

async function remove(): Promise<void> {
  if (!deleting.value || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await api('DELETE', `/events/${deleting.value.id}`)
    deleting.value = null
    await load()
  } catch (cause) {
    formError.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

async function openDetails(event: Pick<EventSummary, 'id'>): Promise<void> {
  detailId.value = event.id
  detail.value = null
  historicalItems.value = []
  detailError.value = ''
  try {
    const [result, hist] = await Promise.all([
      api<EventDetail>('GET', `/events/${event.id}`),
      api<EventHistoricalItemsResponse>('GET', `/events/${event.id}/historical-items`).catch(() => ({
        eventId: event.id,
        seriesId: null,
        occurrenceCount: 1,
        items: [],
      })),
    ])
    if (detailId.value === event.id) {
      detail.value = result
      historicalItems.value = hist.items
    }
  } catch (cause) {
    if (detailId.value === event.id) detailError.value = errorText(cause, t)
  }
}

onMounted(load)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="monet-actions monet-between monet-after">
      <h1>{{ t('nav.events') }}</h1>
      <button
        @click="openEditor()"
        type="button"
        class="monet-button monet-button--primary"
        :disabled="loading"
      >
        <Plus :size="18" aria-hidden="true" />
        {{ t('events.add') }}
      </button>
    </div>

    <div v-if="notice" class="monet-notice monet-notice--success" role="status">{{ notice }}</div>
    <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">{{ error }}</div>

    <section v-if="upcoming.length" class="monet-panel monet-stack" :aria-label="t('events.upcomingTitle')">
      <h2 class="upcoming-heading">
        <CalendarClock :size="18" aria-hidden="true" />
        {{ t('events.upcomingTitle') }}
      </h2>
      <ul class="monet-list" role="list">
        <li v-for="item in upcoming" :key="item.seriesId" class="monet-toolbar upcoming-row">
          <div>
            <strong>
              {{ t('events.upcomingInDays', { name: item.existingEventName ?? item.suggestedName, days: item.daysUntil, date: dateText(item.targetDate) }) }}
            </strong>
            <p v-if="item.historicalProductCount > 0" class="monet-muted">
              {{ t('events.upcomingHistoryCount', { count: item.historicalProductCount }) }}
            </p>
          </div>
          <div class="monet-actions">
            <button
              v-if="item.existingEventId"
              type="button"
              class="monet-button"
              @click="openDetails({ id: item.existingEventId })"
            >
              {{ t('events.openEvent') }}
            </button>
            <button
              v-else
              type="button"
              class="monet-button monet-button--primary"
              :disabled="preparingId === item.sourceEventId"
              :aria-busy="preparingId === item.sourceEventId"
              @click="prepareNextOccurrence(item.sourceEventId)"
            >
              <RefreshCw :size="16" aria-hidden="true" />
              {{ t('events.prepareNext') }}
            </button>
          </div>
        </li>
      </ul>
    </section>

    <progress v-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>
    <div
      v-else-if="events.length"
      class="monet-table-scroll"
      role="region"
      tabindex="0"
      :aria-label="t('nav.events')"
    >
      <table class="monet-table">
        <thead>
          <tr>
            <th scope="col">{{ t('events.name') }}</th>
            <th scope="col" class="monet-align-end">{{ t('events.spent') }}</th>
            <th scope="col" class="monet-align-end">{{ t('events.budget') }}</th>
            <th scope="col">
              <span class="monet-visually-hidden">{{ t('common.edit') }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="event in events" :key="event.id">
            <td>
              <div class="event-name-cell">
                <button
                  type="button"
                  @click="openDetails(event)"
                  class="monet-accent monet-underline monet-align-start monet-pad-block"
                >
                  {{ event.name }}
                </button>
                <span v-if="recurrenceBadge(event)" class="monet-status">{{ recurrenceBadge(event) }}</span>
              </div>
            </td>
            <td class="monet-align-end">{{ euros(event.spentAmount) }}</td>
            <td class="monet-align-end">{{ euros(event.budget) }}</td>
            <td class="monet-align-end">
              <button
                :aria-label="t('common.edit')"
                @click="openEditor(event)"
                type="button"
                class="monet-icon-button monet-button--quiet"
              >
                <Pencil :size="18" aria-hidden="true" />
              </button>
              <button
                :aria-label="t('common.delete')"
                @click="confirmRemoval(event)"
                type="button"
                class="monet-icon-button monet-button--quiet"
              >
                <Trash2 :size="18" aria-hidden="true" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="!error">{{ t('common.empty') }}</p>

    <UiDialog
      v-model="editorOpen"
      :title="t(editing ? 'events.edit' : 'events.add')"
      placement="editor"
      :busy="saving"
    >
      <div class="monet-stack">
        <form @submit.prevent="save" class="monet-form">
          <div class="monet-stack">
            <UiInput v-model="form.name" :label="t('events.name')" maxlength="100" autofocus />
            <label class="monet-control">
              <span>{{ t('transactions.description') }}</span>
              <textarea
                v-model="form.description"
                maxlength="500"
                rows="2"
                class="monet-control__input"
              ></textarea>
            </label>
            <UiInput v-model="form.budget" :label="t('events.budgetEur')" inputmode="decimal" />
            <div class="monet-form__grid">
              <div class="monet-grid-cell">
                <UiInput v-model="form.startDate" type="date" :label="t('events.startDate')" />
              </div>
              <div class="monet-grid-cell">
                <UiInput v-model="form.endDate" type="date" :label="t('events.endDate')" />
              </div>
            </div>

            <UiSelect v-model="form.recurrence" :label="t('events.recurrence')" :items="recurrenceItems" />

            <template v-if="form.recurrence === 'YEARLY'">
              <UiSelect v-model="form.dateRule" :label="t('events.dateRule')" :items="dateRuleItems" />
              <div v-if="form.dateRule === 'FIXED_DATE'" class="monet-form__grid">
                <div class="monet-grid-cell">
                  <UiInput
                    v-model="form.recurrenceMonth"
                    type="number"
                    min="1"
                    max="12"
                    :label="t('events.recurrenceMonth')"
                  />
                </div>
                <div class="monet-grid-cell">
                  <UiInput
                    v-model="form.recurrenceDay"
                    type="number"
                    min="1"
                    max="31"
                    :label="t('events.recurrenceDay')"
                  />
                </div>
              </div>
              <UiInput
                v-else
                v-model="form.easterOffsetDays"
                type="number"
                min="-60"
                max="60"
                :label="t('events.easterOffsetDays')"
              />
            </template>

            <UiInput
              v-if="form.recurrence === 'MONTHLY'"
              v-model="form.recurrenceDay"
              type="number"
              min="1"
              max="31"
              :label="t('events.recurrenceDay')"
            />

            <UiInput
              v-if="form.recurrence !== 'NONE'"
              v-model="form.leadDays"
              type="number"
              min="0"
              max="180"
              :label="t('events.leadDays')"
              :hint="t('events.leadDaysHint')"
            />

            <UiMultiPicker v-model="form.tagIds" :label="t('nav.tags')" :items="tags" />
            <div v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</div>
          </div>
          <footer class="monet-form__footer">
            <div class="monet-spacer" aria-hidden="true"></div>
            <button @click="editorOpen = false" type="button" class="monet-button" :disabled="saving">
              {{ t('common.cancel') }}
            </button>
            <button
              type="submit"
              class="monet-button monet-button--primary"
              :aria-busy="saving"
              :disabled="!form.name.trim() || saving"
            >
              {{ t('common.save') }}
            </button>
          </footer>
        </form>
      </div>
    </UiDialog>

    <UiDialog
      :model-value="deleting !== null"
      @update:model-value="deleting = null"
      :title="t('common.delete')"
      placement="editor"
      :busy="saving"
    >
      <div class="monet-stack">
        <div class="monet-stack">
          <p>{{ t('events.deleteConfirm', { name: deleting?.name }) }}</p>
          <div v-if="formError" class="monet-before monet-notice monet-notice--error" role="alert">
            {{ formError }}
          </div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="deleting = null" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <button
            @click="remove"
            type="button"
            class="monet-button monet-button--danger"
            :aria-busy="saving"
            :disabled="saving"
          >
            {{ t('common.delete') }}
          </button>
        </footer>
      </div>
    </UiDialog>

    <UiDialog
      :model-value="detailId !== null"
      @update:model-value="detailId = null"
      :title="detail?.name ?? t('nav.events')"
      placement="editor"
      wide
    >
      <div class="monet-stack">
        <div class="monet-stack">
          <div v-if="detailError" class="monet-notice monet-notice--error" role="alert">
            {{ detailError }}
          </div>
          <progress v-else-if="!detail" class="monet-progress" :aria-label="t('common.loading')"></progress>
          <template v-else>
            <p v-if="detail.description" class="monet-after">{{ detail.description }}</p>
            <div v-if="detail.recurrence !== 'NONE'" class="monet-actions">
              <span class="monet-status">{{ recurrenceBadge(detail) }}</span>
              <button
                type="button"
                class="monet-button"
                :disabled="preparingId === detail.id"
                :aria-busy="preparingId === detail.id"
                @click="prepareNextOccurrence(detail.id)"
              >
                <RefreshCw :size="16" aria-hidden="true" />
                {{ t('events.prepareNext') }}
              </button>
            </div>
            <dl class="monet-actions monet-roomy monet-after">
              <div>
                <dt>{{ t('events.spent') }}</dt>
                <dd>{{ euros(detail.spentAmount) }}</dd>
              </div>
              <div>
                <dt>{{ t('events.budget') }}</dt>
                <dd>{{ euros(detail.budget) }}</dd>
              </div>
              <div v-if="detail.startDate">
                <dt>{{ t('events.startDate') }}</dt>
                <dd>{{ dateText(detail.startDate) }}</dd>
              </div>
              <div v-if="detail.endDate">
                <dt>{{ t('events.endDate') }}</dt>
                <dd>{{ dateText(detail.endDate) }}</dd>
              </div>
            </dl>
            <div v-if="detail.tags.length" class="monet-actions">
              <span v-for="tag in detail.tags" :key="tag.id" class="monet-status">
                {{ tag.name }}
              </span>
            </div>

            <template v-if="detail.recurrence !== 'NONE' || historicalItems.length">
              <h2 class="monet-before monet-after">{{ t('events.historicalTitle') }}</h2>
              <p v-if="!historicalItems.length" class="monet-muted">{{ t('events.historicalEmpty') }}</p>
              <div v-else class="monet-table-scroll" role="region" tabindex="0" :aria-label="t('events.historicalTitle')">
                <table class="monet-table">
                  <thead>
                    <tr>
                      <th scope="col">{{ t('catalogue.product') }}</th>
                      <th scope="col">{{ t('events.historicalShop') }}</th>
                      <th scope="col" class="monet-align-end">{{ t('events.historicalLastPrice') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="h in historicalItems" :key="`${h.productId}:${h.unit ?? ''}`">
                      <td>
                        <strong>{{ h.productName }}</strong>
                        <span class="monet-muted"> · {{ t('events.historicalCount', { count: h.purchaseCount }) }}</span>
                      </td>
                      <td>{{ h.lastMerchantName ?? t('common.none') }}</td>
                      <td class="monet-align-end monet-number">{{ euros(h.lastTotalPrice) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </template>

            <h2 class="monet-before monet-after">{{ t('events.assignedReceiptItems') }}</h2>
            <p v-if="!detail.receiptItems.length">{{ t('common.empty') }}</p>
            <div v-else class="monet-table-scroll" role="region" tabindex="0" :aria-label="t('nav.events')">
              <table class="monet-table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('receipts.line') }}</th>
                    <th scope="col">{{ t('transactions.date') }}</th>
                    <th scope="col" class="monet-align-end">{{ t('transactions.amount') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="item in detail.receiptItems" :key="item.id">
                    <td>{{ item.rawName }}</td>
                    <td>{{ dateText(item.occurredOn) }}</td>
                    <td class="monet-align-end">{{ euros(item.totalPrice) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <h2 class="monet-before monet-after">{{ t('events.assignedTransactions') }}</h2>
            <p v-if="!detail.transactions.length">{{ t('common.empty') }}</p>
            <div v-else class="monet-table-scroll" role="region" tabindex="0" :aria-label="t('nav.events')">
              <table class="monet-table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('transactions.description') }}</th>
                    <th scope="col">{{ t('transactions.date') }}</th>
                    <th scope="col" class="monet-align-end">{{ t('transactions.amount') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="entry in detail.transactions" :key="entry.id">
                    <td>{{ entry.description || t(`transactions.type.${entry.type}`) }}</td>
                    <td>{{ dateText(entry.occurredOn) }}</td>
                    <td class="monet-align-end">{{ euros(entry.amountEur) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="detailId = null" type="button" class="monet-button">{{ t('common.close') }}</button>
        </footer>
      </div>
    </UiDialog>
  </section>
</template>

<style scoped>
.upcoming-heading { display: inline-flex; align-items: center; gap: 0.4rem; margin: 0; font-size: 1rem; }
.upcoming-row { align-items: center; }
.event-name-cell { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
</style>
