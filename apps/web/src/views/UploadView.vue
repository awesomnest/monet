<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import ReceiptUploadPanel from '@/components/ReceiptUploadPanel.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

function onSharedConsumed(): void {
  if (route.query.shared === undefined) return
  const next = { ...route.query }
  delete next.shared
  void router.replace({ name: 'upload', query: next })
}
</script>

<template>
  <section class="monet-workspace monet-stack">
    <h1>{{ t('receipts.upload.title') }}</h1>
    <ReceiptUploadPanel
      :camera="route.query.camera === '1'"
      :shared="route.query.shared === '1'"
      :shopping-list-id="typeof route.query.shoppingListId === 'string' ? route.query.shoppingListId : null"
      @shared-consumed="onSharedConsumed"
    />
  </section>
</template>
