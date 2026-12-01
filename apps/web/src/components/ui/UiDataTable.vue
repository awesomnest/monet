<script setup lang="ts" generic="T extends { id: string }">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UiPagination from './UiPagination.vue'

const props = withDefaults(defineProps<{
  label: string
  headers: readonly { key: string; title: string }[]
  items: readonly T[]
  empty: string
  loading?: boolean
  total?: number
  pageSize?: number
}>(), { pageSize: 10 })

const page = defineModel<number>('page', { default: 1 })
defineSlots<Record<string, (props: { item: T }) => unknown>>()
const { t } = useI18n()
const localPageSize = ref(10)
const pageSize = computed(() => props.total !== undefined ? props.pageSize : localPageSize.value)
const pages = computed(() => pageSize.value === -1
  ? 1 : Math.max(1, Math.ceil((props.total ?? props.items.length) / pageSize.value)))
const rows = computed(() => {
  if (props.total !== undefined || pageSize.value === -1) return props.items
  const start = (page.value - 1) * pageSize.value
  return props.items.slice(start, start + pageSize.value)
})
watch(pages, (last) => {
  if (props.total === undefined && page.value > last) page.value = last
})

function valueAt(item: T, key: string): unknown {
  return (item as T & Record<string, unknown>)[key]
}
</script>

<template>
  <div class="monet-stack" :aria-busy="loading">
    <progress v-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>
    <div v-if="rows.length" class="monet-table-scroll" role="region" :aria-label="label" tabindex="0">
      <table class="monet-table">
        <caption class="monet-visually-hidden">{{ label }}</caption>
        <thead>
          <tr>
            <th v-for="column in headers" :key="column.key" scope="col">
              <span v-if="!column.title" class="monet-visually-hidden">{{ t('common.actions') }}</span>
              <template v-else>{{ column.title }}</template>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in rows" :key="item.id">
            <td v-for="column in headers" :key="column.key">
              <slot :name="column.key" :item="item">{{ valueAt(item, column.key) }}</slot>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="!loading" class="monet-muted">{{ empty }}</p>
    <div v-if="pages > 1 || page > 1 || (total === undefined && items.length > 10)" class="monet-actions monet-between">
      <label v-if="total === undefined && items.length > 10" class="monet-control">
        <span>{{ t('common.rowsPerPage') }}</span>
        <select v-model.number="localPageSize" class="monet-control__input" :disabled="loading" @change="page = 1">
          <option v-for="size of [10, 25, 50, 100]" :key="size" :value="size">{{ size }}</option>
          <option :value="-1">{{ t('transactions.filterAll') }}</option>
        </select>
      </label>
      <UiPagination :page="page" :pages="pages" :label="label" :disabled="loading" @change="page = $event" />
    </div>
  </div>
</template>
