<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { listWarranties, type WarrantyItem } from '@/api/search'
import { errorText } from '@/utils/errors'

const { t } = useI18n()

const status = ref<'all' | 'active' | 'expiring' | 'expired'>('all')
const items = ref<WarrantyItem[]>([])
const loading = ref(false)
const error = ref('')

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const res = await listWarranties(status.value)
    items.value = res.items
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}

watch(status, () => { void load() })
onMounted(() => { void load() })
</script>

<template>
  <section class="monet-workspace monet-stack">
    <header class="monet-stack">
      <h1>{{ t('warranties.title') }}</h1>
      <p class="monet-muted">{{ t('warranties.subtitle') }}</p>
    </header>

    <div class="monet-tabs" role="tablist">
      <button
        v-for="tab in (['all', 'active', 'expiring', 'expired'] as const)"
        :key="tab"
        type="button"
        class="monet-button monet-button--quiet"
        :aria-current="status === tab ? 'true' : undefined"
        @click="status = tab"
      >
        {{ t(`warranties.filters.${tab}`) }}
      </button>
    </div>

    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

    <div class="monet-panel monet-stack">
      <p v-if="loading" class="monet-muted">{{ t('common.loading') }}</p>
      <p v-else-if="!items.length" class="monet-muted">{{ t('warranties.empty') }}</p>
      <ul v-else class="warranty-list" role="list">
        <li v-for="item in items" :key="item.id" class="warranty-item">
          <div class="monet-stack">
            <strong>{{ item.productName || item.rawName }}</strong>
            <small class="monet-muted">
              {{ item.merchantName || '—' }} · {{ item.occurredOn || '—' }} ·
              <span class="monet-number">{{ item.totalPrice }} {{ item.currency }}</span>
              <template v-if="item.warrantyNote"> · {{ item.warrantyNote }}</template>
            </small>
            <small class="monet-muted">eKasa: <code>{{ item.receiptUid }}</code></small>
          </div>
          <div class="monet-actions">
            <span class="monet-status" :class="{ 'monet-status--warning': item.status !== 'ACTIVE' }">
              {{ t('warranties.until', { date: item.warrantyUntil }) }}
            </span>
            <RouterLink class="monet-button monet-button--quiet" :to="{ name: 'receipt', params: { id: item.receiptId } }">
              {{ t('warranties.openReceipt') }}
            </RouterLink>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.warranty-list { list-style: none; padding: 0; margin: 0; }
.warranty-item { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.7rem 0; border-block-end: 1px solid var(--monet-divider); }
.warranty-item:last-child { border-block-end: none; }
</style>
