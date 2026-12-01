<script setup lang="ts">
import UiDataTable from '@/components/ui/UiDataTable.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { Plus, Pencil } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  PRODUCT_UNITS,
  type Product,
  type ProductDetail,
  type ProductUnit,
  type ProductVariant,
} from '@/api/types'
import ProductPicker from '@/components/catalogue/ProductPicker.vue'
import { errorText } from '@/utils/errors'

const product = defineModel<Product | null>({ required: true })
const { t, locale } = useI18n()
const variants = ref<ProductVariant[]>([])
const loading = ref(false)
const listError = ref('')
const editor = ref(false)
const editing = ref<ProductVariant | null>(null)
const form = ref({ name: '', sizeAmount: '', sizeUnit: 'PIECE' as ProductUnit, barcode: '' })
const saving = ref(false)
const formError = ref('')

const headers = computed(() =>
  ['name', 'size', 'barcode', 'actions'].map((key) => ({
    key,
    title: key === 'actions' ? '' : t(`catalogue.${key}`),
  })),
)
const unitOptions = computed(() =>
  PRODUCT_UNITS.map((value) => ({ value, title: t(`catalogue.units.${value}`) })),
)
const sizeFormat = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 3 }))
const sizeAmount = computed(() => {
  const value = form.value.sizeAmount.trim()
  return /^\d{1,9}([.,]\d{1,3})?$/.test(value) ? value.replace(',', '.') : null
})

async function load(): Promise<void> {
  const id = product.value?.id
  listError.value = ''
  loading.value = Boolean(id)
  if (!id) return
  try {
    const detail = await api<ProductDetail>('GET', `/products/${id}`)
    if (product.value?.id !== id) return
    product.value = detail
    variants.value = detail.variants
  } catch (e) {
    if (product.value?.id === id) listError.value = errorText(e, t)
  } finally {
    if (product.value?.id === id) loading.value = false
  }
}

watch(
  () => product.value?.id,
  () => {
    variants.value = []
    void load()
  },
  { immediate: true },
)

function openEditor(variant: ProductVariant | null = null): void {
  const amount = variant?.sizeAmount ?? ''
  editing.value = variant
  form.value = {
    name: variant?.name ?? '',
    sizeAmount: locale.value === 'sk' ? amount.replace('.', ',') : amount,
    sizeUnit: variant?.sizeUnit ?? product.value?.defaultUnit ?? 'PIECE',
    barcode: variant?.barcode ?? '',
  }
  formError.value = ''
  editor.value = true
}

async function save(): Promise<void> {
  const productId = product.value?.id
  const { name, sizeUnit, barcode } = form.value
  if (!productId || !name.trim() || sizeAmount.value === null || saving.value) return
  saving.value = true
  formError.value = ''
  const body = {
    name: name.trim(),
    sizeAmount: sizeAmount.value,
    sizeUnit,
    barcode: barcode.trim() || null,
  }
  try {
    const current = editing.value
    if (current) {
      await api('PUT', `/product-variants/${current.id}`, { ...body, updatedAt: current.updatedAt })
    } else {
      await api('POST', '/product-variants', { ...body, productId })
    }
    await load()
    editor.value = false
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="monet-workspace monet-stack">
    <ProductPicker v-model="product" :label="t('catalogue.product')" />
    <template v-if="product">
      <div class="monet-actions monet-end monet-after">
        <button
          @click="openEditor()"
          type="button"
          class="monet-button monet-button--primary"
          :disabled="loading || !!listError"
        >
          <Plus :size="18" aria-hidden="true" />
          {{ t('catalogue.addVariant') }}
        </button>
      </div>
      <div v-if="listError" class="monet-after monet-notice monet-notice--error" role="alert">
        {{ listError }}
        <button @click="load" type="button" class="monet-button monet-button--quiet">
          {{ t('common.reload') }}
        </button>
      </div>
      <UiDataTable
        :headers="headers"
        :items="variants"
        :loading="loading"
        :label="t('catalogue.variants')"
        :empty="t('common.empty')"
      >
        <template #size="{ item }">
          {{ sizeFormat.format(Number(item.sizeAmount)) }} {{ t(`catalogue.units.${item.sizeUnit}`) }}
        </template>
        <template #barcode="{ item }">{{ item.barcode ?? t('common.none') }}</template>
        <template #actions="{ item }">
          <div class="monet-actions monet-end">
            <button
              :title="t('catalogue.editVariant')"
              :aria-label="t('catalogue.editVariantAction', { name: item.name })"
              @click="openEditor(item)"
              type="button"
              class="monet-icon-button monet-button--quiet"
              :disabled="loading"
            >
              <Pencil :size="18" aria-hidden="true" />
            </button>
          </div>
        </template>
      </UiDataTable>
    </template>
    <UiDialog
      v-model="editor"
      :title="t(editing ? 'catalogue.editVariant' : 'catalogue.addVariant')"
      placement="editor"
      :busy="saving"
    >
      <form @submit.prevent="save" class="monet-form">
        <div class="monet-stack">
          <UiInput v-model="form.name" :label="t('catalogue.name')" maxlength="100" autofocus />
          <UiInput
            v-model="form.sizeAmount"
            :label="t('catalogue.sizeAmount')"
            inputmode="decimal"
            :error="form.sizeAmount && sizeAmount === null ? t('catalogue.invalidSize') : undefined"
          />
          <UiSelect v-model="form.sizeUnit" :label="t('catalogue.sizeUnit')" :items="unitOptions" />
          <UiInput v-model="form.barcode" :label="t('catalogue.barcode')" maxlength="100" />
          <div v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="editor = false" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="!form.name.trim() || sizeAmount === null || saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </form>
    </UiDialog>
  </section>
</template>
