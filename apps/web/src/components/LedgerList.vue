<script setup lang="ts">
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ReceiptText } from '@lucide/vue'
import { createColumnHelper, FlexRender, getCoreRowModel, useVueTable } from '@tanstack/vue-table'
import { computed, h } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Account, Transaction } from '@/api/types'
import LedgerAmount from './LedgerAmount.vue'

const props = defineProps<{
  items: Transaction[]; page: number; pageSize: number; total: number; ascending: boolean; loading: boolean
  accountFor: (id: string | null) => Account | undefined
  accountLabel: (entry: Transaction) => string
  categoryLabel: (entry: Transaction) => string
}>()
const emit = defineEmits<{ select: [entry: Transaction]; page: [page: number]; sort: [] }>()
const { t } = useI18n()
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))
const hasReceipt = (entry: Transaction) => Boolean(entry.receiptId) && !entry.redacted
const needsReceiptReview = (entry: Transaction) => hasReceipt(entry) && entry.receiptStatus === 'NEEDS_REVIEW'
const column = createColumnHelper<Transaction>()
const columns = [
  column.display({ id: 'date', header: () => t('transactions.date'), cell: ({ row }) => row.original.occurredOn }),
  column.display({ id: 'account', header: () => t('transactions.account'), cell: ({ row }) => props.accountLabel(row.original) }),
  column.display({ id: 'category', header: () => t('transactions.category'), cell: ({ row }) => props.categoryLabel(row.original) }),
  column.display({ id: 'description', header: () => t('transactions.description'), cell: ({ row }) => {
    const entry = row.original
    return h('div', { class: 'entry-description' }, [
      h('button', { class: 'entry-link', type: 'button', onClick: () => emit('select', entry) }, [
        hasReceipt(entry)
          ? h(ReceiptText, { size: 15, class: 'entry-receipt-icon', 'aria-label': t('transactions.hasReceipt') })
          : null,
        h('span', (!entry.redacted && entry.description) || t('transactions.viewEntry')),
      ]),
      entry.redacted ? null : h('small', { class: 'monet-muted' }, [entry.eventName, ...(entry.tags ?? []).map(({ name }) => name)].filter(Boolean).join(' · ')),
      status(entry),
    ])
  } }),
  column.display({ id: 'amount', header: () => t('transactions.amount'), cell: ({ row }) => h(LedgerAmount, {
    entry: row.original,
    accountCurrency: props.accountFor(row.original.accountId)?.currency,
    destinationCurrency: props.accountFor(row.original.toAccountId)?.currency,
  }) }),
]

function status(entry: Transaction) {
  const badges = []
  if (needsReceiptReview(entry)) {
    badges.push(h('span', { class: 'monet-status monet-status--warning entry-receipt-status' }, t('receipts.statuses.NEEDS_REVIEW')))
  }
  const labels = [entry.deleted && t('transactions.deleted'), entry.affectsBalance === false && t('transactions.recordOnly')].filter(Boolean)
  if (labels.length) badges.push(h('small', { class: 'entry-status' }, labels.join(' · ')))
  return badges.length ? h('div', { class: 'entry-statuses' }, badges) : null
}

const table = useVueTable({
  get data() { return props.items }, columns, getRowId: (entry) => entry.id,
  getCoreRowModel: getCoreRowModel(), manualPagination: true, manualSorting: true,
  get rowCount() { return props.total },
  state: {
    get pagination() { return { pageIndex: props.page - 1, pageSize: props.pageSize } },
    get sorting() { return [{ id: 'date', desc: !props.ascending }] },
  },
})
</script>

<template>
  <section class="ledger-list" :aria-label="t('transactions.title')" :aria-busy="loading">
    <p v-if="loading" class="monet-notice" role="status">{{ t('common.loading') }}</p>
    <p v-else-if="!items.length" class="monet-notice">{{ t('common.empty') }}</p>
    <template v-if="items.length">
      <table class="ledger-table">
        <caption class="monet-visually-hidden">{{ t('transactions.title') }}</caption>
        <thead>
          <tr v-for="group in table.getHeaderGroups()" :key="group.id">
            <th v-for="header in group.headers" :key="header.id" scope="col" :class="`cell-${header.id}`"
              :aria-sort="header.id === 'date' ? (ascending ? 'ascending' : 'descending') : undefined">
              <button v-if="header.id === 'date'" type="button" class="monet-button monet-button--quiet" @click="emit('sort')">
                <FlexRender :render="header.column.columnDef.header" :props="header.getContext()" />
                <component :is="ascending ? ArrowUp : ArrowDown" :size="16" aria-hidden="true" />
              </button>
              <FlexRender v-else :render="header.column.columnDef.header" :props="header.getContext()" />
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in table.getRowModel().rows" :key="row.id">
            <td v-for="cell in row.getVisibleCells()" :key="cell.id" :class="`cell-${cell.column.id}`">
              <FlexRender :render="cell.column.columnDef.cell" :props="cell.getContext()" />
            </td>
          </tr>
        </tbody>
      </table>
      <div class="ledger-phone">
        <button type="button" class="monet-button monet-button--quiet" @click="emit('sort')">
          {{ t(ascending ? 'transactions.oldestFirst' : 'transactions.newestFirst') }}
          <component :is="ascending ? ArrowUp : ArrowDown" :size="16" aria-hidden="true" />
        </button>
        <ul role="list">
          <li v-for="row in table.getRowModel().rows" :key="row.id">
            <div class="ledger-phone__details">
              <button type="button" class="monet-button monet-button--quiet ledger-phone__link" @click="emit('select', row.original)">
                <ReceiptText v-if="hasReceipt(row.original)" :size="15" class="entry-receipt-icon" :aria-label="t('transactions.hasReceipt')" />
                <span>{{ (!row.original.redacted && row.original.description) || categoryLabel(row.original) }}</span>
              </button>
              <small class="monet-number">{{ row.original.occurredOn }} · {{ accountLabel(row.original) }}</small>
              <span v-if="needsReceiptReview(row.original)" class="monet-status monet-status--warning entry-receipt-status">
                {{ t('receipts.statuses.NEEDS_REVIEW') }}
              </span>
              <small v-if="row.original.deleted" class="monet-muted">{{ t('transactions.deleted') }}</small>
              <small v-if="row.original.affectsBalance === false" class="monet-muted">{{ t('transactions.recordOnly') }}</small>
            </div>
            <LedgerAmount :entry="row.original" :account-currency="accountFor(row.original.accountId)?.currency"
              :destination-currency="accountFor(row.original.toAccountId)?.currency" />
          </li>
        </ul>
      </div>
    </template>
    <nav v-if="total > pageSize || page > 1" class="ledger-pagination" :aria-label="t('transactions.pagination')">
      <button type="button" class="monet-icon-button" :disabled="page <= 1" :aria-label="t('transactions.previousPage')" @click="emit('page', page - 1)">
        <ChevronLeft :size="18" aria-hidden="true" />
      </button>
      <span class="monet-number" aria-live="polite">{{ t('transactions.pageOf', { page, pages }) }}</span>
      <button type="button" class="monet-icon-button" :disabled="page >= pages" :aria-label="t('transactions.nextPage')" @click="emit('page', page + 1)">
        <ChevronRight :size="18" aria-hidden="true" />
      </button>
    </nav>
  </section>
</template>

<style scoped>
.ledger-list { min-width: 0; background: var(--monet-surface); border: 1px solid var(--monet-divider); }
.ledger-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 0.875rem; }
.ledger-table :is(th, td) { padding: 0.5rem 0.75rem; border-bottom: 1px solid var(--monet-divider); text-align: start; vertical-align: top; }
.ledger-table th { background: var(--monet-rail); vertical-align: middle; }
.ledger-table .cell-date { width: 8rem; font-variant-numeric: tabular-nums; }
.ledger-table .cell-amount { width: 21%; text-align: end; }
.ledger-table :is(.cell-account, .cell-category) { width: 18%; }
.ledger-table :deep(.entry-description) { display: grid; gap: 0.25rem; }
.ledger-table :deep(.entry-statuses) { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.ledger-table :deep(.entry-status) { color: var(--monet-muted); }
.ledger-table :deep(.entry-link) {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: var(--monet-touch);
  color: var(--monet-accent);
  text-align: start;
  text-decoration: underline;
}
.ledger-table :deep(.entry-link:focus-visible) { outline: 2px solid var(--monet-focus); outline-offset: 2px; }
:deep(.entry-receipt-icon) { flex: none; color: var(--monet-muted); }
.entry-receipt-status { width: fit-content; }
.ledger-phone { display: none; }
.ledger-pagination { display: flex; flex-wrap: wrap; justify-content: end; align-items: center; gap: 0.75rem; padding: 0.75rem; }

@media (max-width: 959px) {
  .ledger-table { display: none; }
  .ledger-phone { display: block; }
  .ledger-phone > button { margin: 0.25rem 0.5rem; font-size: 0.875rem; }
  .ledger-phone li { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); gap: 0.625rem; align-items: start; border-block-start: 1px solid var(--monet-divider); padding: 0.5rem 0.75rem; }
  .ledger-phone__details { display: grid; gap: 0.25rem; }
  .ledger-phone__link { justify-content: start; gap: 0.375rem; padding: 0; text-align: start; color: var(--monet-accent); }
  .ledger-phone__details small { color: var(--monet-muted); }
  .ledger-phone li > :last-child { padding-block-start: 0.625rem; max-width: 10rem; min-width: 0; text-align: end; }
}
</style>
