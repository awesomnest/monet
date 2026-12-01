<script setup lang="ts">
import UiSelect from '@/components/ui/UiSelect.vue'
import UiDataTable from '@/components/ui/UiDataTable.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { Pencil, Trash2 } from '@lucide/vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  MAPPING_SOURCES,
  type ItemMapping,
  type MappingSource,
  type Product,
  type ProductDetail,
  type ProductVariant,
} from '@/api/types'
import ProductPicker from '@/components/catalogue/ProductPicker.vue'
import { productLabel } from '@/utils/catalogue'
import { errorText } from '@/utils/errors'

const { t, locale } = useI18n()
const mappings = ref<ItemMapping[]>([])
const merchantFilter = ref<string | null>(null)
const sourceFilter = ref<MappingSource | null>(null)
const page = ref(1)
const loading = ref(false)
const listError = ref('')

const editing = ref<ItemMapping | null>(null)
const deleting = ref<ItemMapping | null>(null)
const selectedProduct = ref<Product | null>(null)
const variants = ref<ProductVariant[]>([])
const variantId = ref<string | null>(null)
const loadingVariants = ref(false)
const variantError = ref('')
let variantRequest = 0
const saving = ref(false)
const formError = ref('')

const headers = computed(() =>
  ['merchant', 'normalizedName', 'product', 'source', 'actions'].map((key) => ({
    key,
    title: key === 'actions' ? '' : t(`catalogue.${key}`),
  })),
)
const sourceOptions = computed(() =>
  MAPPING_SOURCES.map((value) => ({ value, title: t(`catalogue.sources.${value}`) })),
)

const merchantOptions = computed(() => {
  const merchants = new Map<string, string>()
  for (const { merchant } of mappings.value) {
    if (merchant)
      merchants.set(
        merchant.id,
        merchant.ico ? `${merchant.name} (${merchant.ico})` : merchant.name,
      )
  }
  const scoped = Array.from(merchants, ([value, title]) => ({ value, title }))
  scoped.sort((a, b) => a.title.localeCompare(b.title, locale.value))
  return [{ value: 'global', title: t('catalogue.global') }, ...scoped]
})
const filtered = computed(() =>
  mappings.value.filter(
    (mapping) =>
      (!merchantFilter.value || (mapping.merchant?.id ?? 'global') === merchantFilter.value) &&
      (!sourceFilter.value || mapping.source === sourceFilter.value),
  ),
)
watch([merchantFilter, sourceFilter], () => {
  page.value = 1
})

async function load(): Promise<void> {
  loading.value = true
  listError.value = ''
  try {
    mappings.value = await api<ItemMapping[]>('GET', '/item-mappings')
    if (
      merchantFilter.value &&
      !merchantOptions.value.some(({ value }) => value === merchantFilter.value)
    ) {
      merchantFilter.value = null
    }
  } catch (e) {
    listError.value = errorText(e, t)
  } finally {
    loading.value = false
  }
}

async function selectProduct(
  product: Product | null,
  initialVariantId: string | null = null,
): Promise<void> {
  const request = ++variantRequest
  selectedProduct.value = product
  variants.value = []
  variantId.value = null
  variantError.value = ''
  loadingVariants.value = Boolean(product)
  if (!product) return
  try {
    const detail = await api<ProductDetail>('GET', `/products/${product.id}`)
    if (request !== variantRequest) return
    variants.value = detail.variants
    variantId.value = detail.variants.some(({ id }) => id === initialVariantId)
      ? initialVariantId
      : null
  } catch (e) {
    if (request === variantRequest) variantError.value = errorText(e, t)
  } finally {
    if (request === variantRequest) loadingVariants.value = false
  }
}

function openEditor(mapping: ItemMapping): void {
  editing.value = mapping
  formError.value = ''
  void selectProduct(mapping.product, mapping.productVariant?.id)
}

function openDelete(mapping: ItemMapping): void {
  deleting.value = mapping
  formError.value = ''
}

async function save(): Promise<void> {
  const mapping = editing.value
  const product = selectedProduct.value
  if (!mapping || !product || loadingVariants.value || variantError.value || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await api('PUT', `/item-mappings/${mapping.id}`, {
      productId: product.id,
      productVariantId: variantId.value,
      updatedAt: mapping.updatedAt,
    })
    await load()
    editing.value = null
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

async function remove(): Promise<void> {
  if (!deleting.value || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await api('DELETE', `/item-mappings/${deleting.value.id}`)
    deleting.value = null
    await load()
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

function merchantName(mapping: ItemMapping): string {
  return mapping.merchant?.name ?? t('catalogue.global')
}

onMounted(load)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="monet-after monet-form__grid">
      <div class="monet-grid-cell">
        <UiSelect
          v-model="merchantFilter"
          :label="t('catalogue.merchant')"
          :items="merchantOptions"
          :empty="t('catalogue.allMerchants')"
        />
      </div>
      <div class="monet-grid-cell">
        <UiSelect
          v-model="sourceFilter"
          :label="t('catalogue.source')"
          :items="sourceOptions"
          :empty="t('catalogue.allSources')"
        />
      </div>
    </div>
    <div v-if="listError" class="monet-after monet-notice monet-notice--error" role="alert">
      {{ listError }}
      <button @click="load" type="button" class="monet-button monet-button--quiet">
        {{ t('common.reload') }}
      </button>
    </div>
    <UiDataTable
      v-model:page="page"
      :headers="headers"
      :items="filtered"
      :loading="loading"
      :label="t('catalogue.mappings')"
      :empty="t('catalogue.noMappings')"
    >
      <template #merchant="{ item }">{{ merchantName(item) }}</template>
      <template #product="{ item }">
        {{ productLabel(item.product) }}
        <div v-if="item.productVariant" class="monet-small">{{ item.productVariant.name }}</div>
      </template>
      <template #source="{ item }">{{ t(`catalogue.sources.${item.source}`) }}</template>
      <template #actions="{ item }">
        <div class="monet-actions monet-end">
          <button
            :title="t('catalogue.editMapping')"
            :aria-label="t('catalogue.editMappingAction', { name: item.normalizedName })"
            @click="openEditor(item)"
            type="button"
            class="monet-icon-button monet-button--quiet"
            :disabled="loading"
          >
            <Pencil :size="18" aria-hidden="true" />
          </button>
          <button
            :title="t('catalogue.deleteMapping')"
            :aria-label="t('catalogue.deleteMappingAction', { name: item.normalizedName })"
            @click="openDelete(item)"
            type="button"
            class="monet-icon-button monet-button--quiet"
            :disabled="loading"
          >
            <Trash2 :size="18" aria-hidden="true" />
          </button>
        </div>
      </template>
    </UiDataTable>
    <UiDialog
      :model-value="!!editing"
      @update:model-value="editing = null"
      :title="t('catalogue.editMapping')"
      placement="editor"
      :busy="saving"
    >
      <div v-if="editing" class="monet-stack">
        <p class="monet-muted">{{ `${editing.normalizedName} · ${merchantName(editing)}` }}</p>
        <div class="monet-stack">
          <ProductPicker
            :model-value="selectedProduct"
            :label="t('catalogue.product')"
            :disabled="saving"
            @update:model-value="selectProduct($event)"
          />
          <UiSelect
            v-if="selectedProduct"
            v-model="variantId"
            :label="t('catalogue.variant')"
            :disabled="loadingVariants || !!variantError || saving"
            :items="variants.map((option) => ({ value: option.id, title: option.name }))"
            :empty="t('common.none')"
          />
          <div v-if="variantError" class="monet-notice monet-notice--error" role="alert">
            {{ variantError }}
            <button
              @click="selectProduct(selectedProduct, editing?.productVariant?.id)"
              type="button"
              class="monet-button monet-button--quiet"
            >
              {{ t('common.reload') }}
            </button>
          </div>
          <div v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="editing = null" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <button
            @click="save"
            type="button"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="!selectedProduct || loadingVariants || !!variantError || saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </div>
    </UiDialog>
    <UiDialog
      :model-value="!!deleting"
      @update:model-value="deleting = null"
      :title="t('catalogue.deleteMapping')"
      placement="editor"
      :busy="saving"
    >
      <div v-if="deleting" class="monet-stack">
        <div class="monet-stack">
          {{
            t('catalogue.deleteMappingConfirm', {
              name: deleting.normalizedName,
              merchant: merchantName(deleting),
            })
          }}
          <div v-if="formError" class="monet-before monet-notice monet-notice--error" role="alert">
            {{ formError }}
          </div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="deleting = null" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <button
            @click="remove"
            type="button"
            class="monet-button monet-button--danger"
            :aria-busy="saving"
            :disabled="saving"
          >
            {{ t('common.delete') }}
          </button>
        </footer>
      </div>
    </UiDialog>
  </section>
</template>
