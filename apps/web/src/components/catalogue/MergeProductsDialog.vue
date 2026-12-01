<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, ApiError } from '@/api/client'
import type { Product } from '@/api/types'
import ProductPicker from '@/components/catalogue/ProductPicker.vue'
import { productLabel } from '@/utils/catalogue'
import { errorText } from '@/utils/errors'

const props = defineProps<{ source: Product }>()
const emit = defineEmits<{ close: []; merged: [target: Product] }>()
const { t, n } = useI18n()

const target = ref<Product | null>(null)
const receiptItemCount = ref<number | null>(null)
const loading = ref(false)
const saving = ref(false)
const previewError = ref('')
const mergeError = ref('')

async function loadPreview(): Promise<void> {
  loading.value = true
  previewError.value = ''
  receiptItemCount.value = null
  try {
    const preview = await api<{ receiptItemCount: number }>(
      'GET',
      `/products/${props.source.id}/merge-preview`,
    )
    receiptItemCount.value = preview.receiptItemCount
  } catch (e) {
    previewError.value = errorText(e, t)
  } finally {
    loading.value = false
  }
}

async function merge(): Promise<void> {
  if (!target.value || receiptItemCount.value === null || saving.value) return
  const selected = target.value
  saving.value = true
  mergeError.value = ''
  try {
    await api('POST', `/products/${props.source.id}/merge`, {
      targetProductId: selected.id,
      expectedReceiptItemCount: receiptItemCount.value,
    })
    emit('merged', selected)
  } catch (e) {
    mergeError.value = errorText(e, t)
    if (e instanceof ApiError && e.code === 'MERGE_RECEIPT_ITEM_COUNT_CHANGED') {
      await loadPreview()
    }
  } finally {
    saving.value = false
  }
}

onMounted(loadPreview)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <UiDialog
      :model-value="true"
      @update:model-value="emit('close')"
      :title="t('catalogue.mergeProducts')"
      placement="editor"
      :busy="saving"
    >
      <div class="monet-stack">
        <div class="monet-stack">
          <div class="monet-small monet-muted">{{ t('catalogue.mergeSource') }}</div>
          <p class="monet-after">{{ productLabel(source) }}</p>
          <ProductPicker
            v-model="target"
            :label="t('catalogue.mergeTarget')"
            :exclude-id="source.id"
            :disabled="saving"
          />
          <progress v-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>
          <div v-if="previewError" class="monet-before monet-notice monet-notice--error" role="alert">
            {{ previewError }}
            <button @click="loadPreview" type="button" class="monet-button monet-button--quiet">
              {{ t('common.reload') }}
            </button>
          </div>
          <div
            v-if="target && receiptItemCount !== null"
            class="monet-before monet-notice monet-notice--warning"
            role="status"
          >
            <p>
              {{
                t('catalogue.mergeConfirm', {
                  source: productLabel(source),
                  target: productLabel(target),
                })
              }}
            </p>
            <p class="monet-before monet-strong">
              {{ t('catalogue.mergeCount', { count: n(receiptItemCount) }) }}
            </p>
          </div>
          <div v-if="mergeError" class="monet-before monet-notice monet-notice--error" role="alert">
            {{ mergeError }}
          </div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="emit('close')" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <button
            @click="merge"
            type="button"
            class="monet-button monet-button--danger"
            :aria-busy="saving"
            :disabled="!target || receiptItemCount === null || saving"
          >
            {{ t('catalogue.mergeProducts') }}
          </button>
        </footer>
      </div>
    </UiDialog>
  </section>
</template>
