<script setup lang="ts">
import { CircleAlert, CircleCheck, Clock, Copy, FileText } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { ReceiptStatus } from '@/api/types'

defineProps<{ status: ReceiptStatus }>()
const { t } = useI18n()
const indicators = {
  NEW: { icon: FileText, tone: '' },
  PROCESSING: { icon: Clock, tone: '' },
  PROCESSED: { icon: CircleCheck, tone: 'monet-status--success' },
  NEEDS_REVIEW: { icon: CircleAlert, tone: 'monet-status--warning' },
  FAILED: { icon: CircleAlert, tone: 'monet-status--error' },
  DUPLICATE: { icon: Copy, tone: 'monet-status--warning' },
} satisfies Record<ReceiptStatus, { icon: typeof FileText; tone: string }>
</script>

<template>
  <span class="monet-status" :class="indicators[status].tone">
    <component :is="indicators[status].icon" :size="16" aria-hidden="true" />{{ t(`receipts.statuses.${status}`) }}
  </span>
</template>
