<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { globalSearch, type GlobalSearchResult } from '@/api/search'
import UiDialog from '@/components/ui/UiDialog.vue'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const { t } = useI18n()
const router = useRouter()

const query = ref('')
const loading = ref(false)
const results = ref<GlobalSearchResult | null>(null)
let debounceTimer: ReturnType<typeof setTimeout> | undefined

watch(query, (val) => {
  clearTimeout(debounceTimer)
  const trimmed = val.trim()
  if (!trimmed) {
    results.value = null
    return
  }
  debounceTimer = setTimeout(async () => {
    loading.value = true
    try {
      results.value = await globalSearch(trimmed, 6)
    } catch {
      results.value = null
    } finally {
      loading.value = false
    }
  }, 180)
})

watch(() => props.modelValue, (open) => {
  if (!open) {
    query.value = ''
    results.value = null
  }
})

function go(to: Parameters<typeof router.push>[0]): void {
  emit('update:modelValue', false)
  void router.push(to)
}
</script>

<template>
  <UiDialog
    :model-value="modelValue"
    :title="t('search.title')"
    placement="quick-add"
    @update:model-value="(v) => emit('update:modelValue', v)"
  >
    <div class="monet-stack cmd-search">
      <input
        v-model="query"
        class="monet-input"
        type="search"
        autofocus
        :placeholder="t('search.placeholder')"
      />
      <p v-if="loading" class="monet-muted">{{ t('common.loading') }}</p>
      <template v-else-if="results">
        <div v-if="results.transactions.length" class="monet-stack">
          <small class="monet-muted">{{ t('nav.transactions') }}</small>
          <button
            v-for="tx in results.transactions"
            :key="tx.id"
            type="button"
            class="cmd-row"
            @click="go({ name: 'transactions' })"
          >
            <span>{{ tx.description || tx.merchantName || tx.accountName }}</span>
            <small class="monet-muted monet-number">{{ tx.occurredOn }} · {{ tx.amount }} {{ tx.currency }}</small>
          </button>
        </div>
        <div v-if="results.receipts.length" class="monet-stack">
          <small class="monet-muted">{{ t('search.receipts') }}</small>
          <button
            v-for="r in results.receipts"
            :key="r.id"
            type="button"
            class="cmd-row"
            @click="go({ name: 'receipt', params: { id: r.id } })"
          >
            <span>{{ r.merchantName || r.uid }}</span>
            <small class="monet-muted monet-number">{{ r.occurredOn || '—' }} · {{ r.totalAmount || '—' }} {{ r.currency }}</small>
          </button>
        </div>
        <div v-if="results.receiptItems.length" class="monet-stack">
          <small class="monet-muted">{{ t('search.items') }}</small>
          <button
            v-for="item in results.receiptItems"
            :key="item.id"
            type="button"
            class="cmd-row"
            @click="go({ name: 'receipt', params: { id: item.receiptId } })"
          >
            <span>{{ item.productName || item.rawName }}</span>
            <small class="monet-muted monet-number">
              {{ item.merchantName || '' }} · {{ item.totalPrice }} {{ item.currency }}
              <template v-if="item.warrantyUntil"> · {{ t('warranties.until', { date: item.warrantyUntil }) }}</template>
            </small>
          </button>
        </div>
        <div v-if="results.events.length" class="monet-stack">
          <small class="monet-muted">{{ t('nav.events') }}</small>
          <button
            v-for="ev in results.events"
            :key="ev.id"
            type="button"
            class="cmd-row"
            @click="go({ name: 'events' })"
          >
            <span>{{ ev.name }}</span>
            <small class="monet-muted">{{ ev.startDate || '' }}</small>
          </button>
        </div>
        <div v-if="results.tags.length" class="monet-stack">
          <small class="monet-muted">{{ t('nav.tags') }}</small>
          <button
            v-for="tag in results.tags"
            :key="tag.id"
            type="button"
            class="cmd-row"
            @click="go({ name: 'tags' })"
          >
            <span>#{{ tag.name }}</span>
          </button>
        </div>
        <p
          v-if="!results.transactions.length && !results.receipts.length && !results.receiptItems.length && !results.events.length && !results.tags.length"
          class="monet-muted"
        >
          {{ t('search.empty') }}
        </p>
      </template>
    </div>
  </UiDialog>
</template>

<style scoped>
.cmd-search { min-width: min(32rem, 85vw); max-height: 70vh; overflow-y: auto; }
.cmd-row { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; width: 100%; text-align: left; padding: 0.45rem 0.6rem; border: 1px solid var(--monet-divider); border-radius: 0.375rem; background: transparent; color: inherit; cursor: pointer; }
.cmd-row:hover { background: var(--monet-surface-subtle, rgba(128,128,128,0.12)); }
</style>
