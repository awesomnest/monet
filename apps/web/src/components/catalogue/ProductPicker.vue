<script setup lang="ts">
import UiInput from '@/components/ui/UiInput.vue'
import UiPagination from '@/components/ui/UiPagination.vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { Page, Product } from '@/api/types'
import { productLabel } from '@/utils/catalogue'
import { errorText } from '@/utils/errors'

const props = defineProps<{ label: string; excludeId?: string; disabled?: boolean }>()
const selected = defineModel<Product | null>({ required: true })
const { t } = useI18n()

const search = ref('')
const results = ref<Page<Product> | null>(null)
const loading = ref(false)
const error = ref('')
let appliedSearch = ''

const items = computed(() => results.value?.items.filter(({ id }) => id !== props.excludeId) ?? [])
const pageCount = computed(() =>
  results.value ? Math.ceil(results.value.total / results.value.pageSize) : 0,
)

async function load(page: number): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  const query = new URLSearchParams({
    search: appliedSearch,
    page: String(page),
    pageSize: '5',
    includeInactive: 'true',
  })
  try {
    results.value = await api<Page<Product>>('GET', `/products?${query}`)
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    loading.value = false
  }
}

function submitSearch(): void {
  if (loading.value || props.disabled) return
  appliedSearch = search.value?.trim() ?? ''
  results.value = null
  void load(1)
}

function changeProduct(): void {
  search.value = ''
  submitSearch()
  selected.value = null
}

onMounted(() => {
  if (!selected.value) void load(1)
})
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div v-if="selected" class="monet-actions monet-between monet-after">
      <div>
        <div class="monet-small monet-muted">{{ label }}</div>
        <div>{{ productLabel(selected) }}</div>
        <div v-if="!selected.isActive" class="monet-small">{{ t('catalogue.inactive') }}</div>
      </div>
      <button
        @click="changeProduct"
        type="button"
        class="monet-button monet-button--quiet"
        :disabled="disabled"
      >
        {{ t('catalogue.changeProduct') }}
      </button>
    </div>
    <div v-else>
      <p class="monet-strong monet-after">{{ label }}</p>
      <form @submit.prevent="submitSearch" class="monet-actions monet-after monet-form">
        <UiInput
          v-model="search"
          :label="t('receipts.searchProducts')"
          :disabled="disabled"
          class="monet-grow"
          type="search"
        />
        <button type="submit" class="monet-button" :aria-busy="loading" :disabled="disabled || loading">
          {{ t('receipts.search') }}
        </button>
      </form>
      <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">
        {{ error }}
        <button @click="load(results?.page ?? 1)" type="button" class="monet-button monet-button--quiet">
          {{ t('common.reload') }}
        </button>
      </div>
      <ul v-else-if="items.length" :aria-label="label" class="monet-list monet-action-list" role="list">
        <li v-for="item in items" :key="item.id">
          <button
            :title="productLabel(item)"
            @click="selected = item"
            type="button"
            class="monet-start monet-button monet-button--quiet monet-fill"
            :disabled="disabled || loading"
          >
            <span>{{ productLabel(item) }}</span>
            <span v-if="!item.isActive" class="monet-inset-start monet-small">
              {{ t('catalogue.inactive') }}
            </span>
          </button>
        </li>
      </ul>
      <p v-else-if="!loading" class="monet-muted">{{ t('catalogue.noProducts') }}</p>
      <UiPagination
        v-if="results && pageCount > 1"
        :disabled="disabled || loading"
        :page="results.page"
        :pages="pageCount"
        :label="t('common.loading')"
        @change="load"
      />
    </div>
  </section>
</template>
