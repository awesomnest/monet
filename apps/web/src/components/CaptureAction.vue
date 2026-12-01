<script setup lang="ts">
import { ArrowRightLeft, Plus, ReceiptText } from '@lucide/vue'
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const { t } = useI18n()
const open = ref(false)

watch([() => route.name, () => route.query.capture], ([name, capture]) => {
  if (name === 'upload' && capture === '1') {
    open.value = true
    void router.replace({ name: 'upload', query: { ...route.query, capture: undefined } })
  }
}, { immediate: true })
</script>

<template>
  <UiDialog v-model="open" :title="t('capture.quickAdd')" placement="quick-add">
    <template #trigger>
      <button type="button" class="monet-icon-button monet-button--primary capture-action" :aria-label="t('capture.quickAdd')">
        <Plus :size="24" aria-hidden="true" />
      </button>
    </template>
    <div class="capture-actions">
      <RouterLink class="monet-button" :to="{ name: 'upload' }" @click="open = false">
        <ReceiptText :size="20" aria-hidden="true" />{{ t('capture.receipt') }}
      </RouterLink>
      <RouterLink v-if="auth.canUseMoney" class="monet-button"
        :to="{ name: 'transactions', query: { ...(route.name === 'transactions' ? route.query : {}), new: '1' } }" @click="open = false">
        <ArrowRightLeft :size="20" aria-hidden="true" />{{ t('capture.transaction') }}
      </RouterLink>
    </div>
  </UiDialog>
</template>

<style scoped>
.capture-action {
  position: fixed;
  z-index: 5;
  inset-inline-end: max(var(--shell-gutter), env(safe-area-inset-right));
  inset-block-end: calc(var(--shell-dock, 0px) + env(safe-area-inset-bottom) + 16px);
  width: var(--monet-quick-add);
  height: var(--monet-quick-add);
  box-shadow: 0 2px 6px rgb(0 0 0 / 25%);
}

.capture-actions {
  display: grid;
  gap: 0.5rem;
}

.capture-actions > a {
  justify-content: start;
  min-height: 48px;
}
</style>
