<script setup lang="ts">
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { useI18n } from 'vue-i18n'

defineProps<{ page: number; pages: number; label: string; disabled?: boolean }>()
const emit = defineEmits<{ change: [page: number] }>()
const { t } = useI18n()
</script>

<template>
  <nav v-if="pages > 1 || page > 1" class="pagination" :aria-label="label">
    <button type="button" class="monet-icon-button" :disabled="disabled || page <= 1" :aria-label="t('transactions.previousPage')"
      @click="emit('change', page - 1)"><ChevronLeft :size="18" aria-hidden="true" /></button>
    <span class="monet-number" aria-live="polite">{{ t('transactions.pageOf', { page, pages }) }}</span>
    <button type="button" class="monet-icon-button" :disabled="disabled || page >= pages" :aria-label="t('transactions.nextPage')"
      @click="emit('change', page + 1)"><ChevronRight :size="18" aria-hidden="true" /></button>
  </nav>
</template>

<style scoped>
.pagination { display: flex; flex-wrap: wrap; justify-content: end; align-items: center; gap: 0.75rem; padding: 0.75rem; }
</style>
