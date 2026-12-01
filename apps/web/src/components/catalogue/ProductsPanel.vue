<script setup lang="ts">
import UiInput from '@/components/ui/UiInput.vue'
import UiDataTable from '@/components/ui/UiDataTable.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { Plus, X, ChartLine, Pencil, Package, GitMerge } from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  PRODUCT_UNITS,
  type Brand,
  type CatalogueProduct,
  type Category,
  type Page,
  type Product,
  type ProductUnit,
} from '@/api/types'
import MergeProductsDialog from '@/components/catalogue/MergeProductsDialog.vue'
import { categoryName, categoryPaths } from '@/utils/categories'
import { productLabel } from '@/utils/catalogue'
import { errorText } from '@/utils/errors'

const emit = defineEmits<{ variants: [product: Product] }>()
const { t, locale } = useI18n()

const search = ref('')
const includeInactive = ref(false)
const products = ref<CatalogueProduct[]>([])
const page = ref(1)
const pageSize = 25
const total = ref(0)
const loading = ref(false)
const listError = ref('')
let filters = new URLSearchParams()
let latestRequest = 0

const editor = ref(false)
const editing = ref<CatalogueProduct | null>(null)
const brands = ref<Brand[]>([])
const categories = ref<Category[]>([])
const form = ref({
  name: '',
  brandId: null as string | null,
  categoryId: null as string | null,
  defaultUnit: null as ProductUnit | null,
  isActive: true,
})
const saving = ref(false)
const loadingOptions = ref(false)
const optionError = ref('')
const formError = ref('')
const mergeSource = ref<Product | null>(null)
const mergedTarget = ref<Product | null>(null)

const headers = computed(() =>
  ['name', 'brand', 'category', 'defaultUnit', 'actions'].map((key) => ({
    key,
    title: key === 'actions' ? '' : t(`catalogue.${key}`),
  })),
)
const unitOptions = computed(() =>
  PRODUCT_UNITS.map((value) => ({ value, title: t(`catalogue.units.${value}`) })),
)
const categoryOptions = computed(() =>
  categoryPaths(categories.value, locale.value)
    .filter((item) => !item.deleted || item.value === editing.value?.categoryId)
    .map((item) => ({
      ...item,
      title: item.deleted ? t('categories.deleted', { name: item.title }) : item.title,
    })),
)

function categoryTitle(category: CatalogueProduct['category']): string {
  if (!category) return t('common.none')
  const name = categoryName(category, locale.value)
  return category.deletedAt ? t('categories.deleted', { name }) : name
}

async function load(nextPage: number): Promise<void> {
  const request = ++latestRequest
  loading.value = true
  listError.value = ''
  const query = new URLSearchParams(filters)
  query.set('page', String(nextPage))
  query.set('pageSize', String(pageSize))
  try {
    const result = await api<Page<CatalogueProduct>>('GET', `/products?${query}`)
    if (request !== latestRequest) return
    const lastPage = Math.max(1, Math.ceil(result.total / pageSize))
    if (nextPage > lastPage) {
      await load(lastPage)
      return
    }
    products.value = result.items
    total.value = result.total
    page.value = result.page
  } catch (e) {
    if (request === latestRequest) listError.value = errorText(e, t)
  } finally {
    if (request === latestRequest) loading.value = false
  }
}

function searchProducts(): void {
  if (loading.value) return
  filters = new URLSearchParams({ search: search.value?.trim() ?? '' })
  if (includeInactive.value) filters.set('includeInactive', 'true')
  void load(1)
}

async function loadOptions(): Promise<void> {
  if (loadingOptions.value) return
  loadingOptions.value = true
  optionError.value = ''
  try {
    const [loadedBrands, loadedCategories] = await Promise.all([
      api<Brand[]>('GET', '/brands'),
      api<Category[]>('GET', '/categories?includeDeleted=true'),
    ])
    brands.value = loadedBrands
    categories.value = loadedCategories
  } catch (e) {
    optionError.value = errorText(e, t)
  } finally {
    loadingOptions.value = false
  }
}

function openEditor(product: CatalogueProduct | null = null): void {
  editing.value = product
  form.value = {
    name: product?.name ?? '',
    brandId: product?.brandId ?? null,
    categoryId: product?.categoryId ?? null,
    defaultUnit: product?.defaultUnit ?? null,
    isActive: product?.isActive ?? true,
  }
  formError.value = ''
  editor.value = true
  void loadOptions()
}

async function save(): Promise<void> {
  const { name, brandId, categoryId, defaultUnit, isActive } = form.value
  if (!name.trim() || saving.value || loadingOptions.value || optionError.value) return
  saving.value = true
  formError.value = ''
  const body = { name: name.trim(), brandId, categoryId, defaultUnit }
  const current = editing.value
  try {
    if (current) {
      await api('PUT', `/products/${current.id}`, {
        ...body,
        isActive,
        updatedAt: current.updatedAt,
      })
    } else {
      await api('POST', '/products', body)
    }
    await load(page.value)
    editor.value = false
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

function merged(target: Product): void {
  mergeSource.value = null
  mergedTarget.value = target
  void load(page.value)
}

onMounted(() => load(1))
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="monet-actions monet-between monet-after">
      <form @submit.prevent="searchProducts" class="monet-actions monet-grow monet-form">
        <UiInput v-model="search" :label="t('receipts.searchProducts')" class="monet-grow" type="search" />
        <label class="monet-check">
          <input type="checkbox" v-model="includeInactive" />
          {{ t('catalogue.includeInactive') }}
        </label>
        <button type="submit" class="monet-button" :aria-busy="loading" :disabled="loading">
          {{ t('receipts.search') }}
        </button>
      </form>
      <button @click="openEditor()" type="button" class="monet-button monet-button--primary">
        <Plus :size="18" aria-hidden="true" />
        {{ t('catalogue.addProduct') }}
      </button>
    </div>
    <div v-if="listError" class="monet-after monet-notice monet-notice--error" role="alert">
      {{ listError }}
      <button @click="load(page)" type="button" class="monet-button monet-button--quiet">
        {{ t('common.reload') }}
      </button>
    </div>
    <div
      v-if="mergedTarget"
      class="monet-after monet-notice monet-notice--success monet-notice--dismissible"
      role="status"
    >
      {{ t('catalogue.mergeDone', { name: productLabel(mergedTarget) }) }}
      <button
        type="button"
        class="monet-icon-button monet-button--quiet"
        :aria-label="t('common.close')"
        @click="mergedTarget = null"
      >
        <X :size="18" aria-hidden="true" />
      </button>
    </div>
    <UiDataTable
      :headers="headers"
      :items="products"
      :page="page"
      :loading="loading"
      @update:page="load"
      :label="t('nav.products')"
      :empty="t('catalogue.noProducts')"
      :total="total"
      :page-size="pageSize"
    >
      <template #name="{ item }">
        {{ item.name }}
        <div v-if="!item.isActive" class="monet-small monet-muted">
          {{ t('catalogue.inactive') }}
        </div>
      </template>
      <template #brand="{ item }">{{ item.brand?.name ?? t('common.none') }}</template>
      <template #category="{ item }">{{ categoryTitle(item.category) }}</template>
      <template #defaultUnit="{ item }">
        {{ item.defaultUnit ? t(`catalogue.units.${item.defaultUnit}`) : t('common.none') }}
      </template>
      <template #actions="{ item }">
        <div class="monet-actions monet-end">
          <RouterLink
            :title="t('prices.history')"
            :aria-label="t('prices.open', { name: item.name })"
            :to="{ name: 'product-prices', params: { id: item.id } }"
            class="monet-icon-button monet-button--quiet"
          >
            <ChartLine :size="18" aria-hidden="true" />
          </RouterLink>
          <button
            :title="t('catalogue.editProduct')"
            :aria-label="t('catalogue.editProductAction', { name: item.name })"
            @click="openEditor(item)"
            type="button"
            class="monet-icon-button monet-button--quiet"
            :disabled="loading"
          >
            <Pencil :size="18" aria-hidden="true" />
          </button>
          <button
            :title="t('catalogue.variants')"
            :aria-label="t('catalogue.variantsAction', { name: item.name })"
            @click="emit('variants', item)"
            type="button"
            class="monet-icon-button monet-button--quiet"
            :disabled="loading"
          >
            <Package :size="18" aria-hidden="true" />
          </button>
          <button
            :title="t('catalogue.mergeProducts')"
            :aria-label="t('catalogue.mergeAction', { name: item.name })"
            @click="mergeSource = item"
            type="button"
            class="monet-icon-button monet-button--quiet"
            :disabled="loading"
          >
            <GitMerge :size="18" aria-hidden="true" />
          </button>
        </div>
      </template>
    </UiDataTable>
    <UiDialog
      v-model="editor"
      :title="t(editing ? 'catalogue.editProduct' : 'catalogue.addProduct')"
      placement="editor"
      :busy="saving"
    >
      <form @submit.prevent="save" class="monet-form">
        <div class="monet-stack">
          <progress
            v-if="loadingOptions"
            class="monet-after monet-progress"
            :aria-label="t('common.loading')"
          ></progress>
          <UiInput v-model="form.name" :label="t('catalogue.name')" maxlength="200" autofocus />
          <UiPicker
            v-model="form.brandId"
            :label="t('catalogue.brand')"
            :disabled="loadingOptions || !!optionError"
            :items="brands.map((option) => ({ value: option.id, title: option.name }))"
            clearable
          />
          <UiPicker
            v-model="form.categoryId"
            :label="t('catalogue.category')"
            :disabled="loadingOptions || !!optionError"
            :items="categoryOptions"
            clearable
          />
          <UiSelect
            v-model="form.defaultUnit"
            :label="t('catalogue.defaultUnit')"
            :items="unitOptions"
            :empty="t('common.none')"
          />
          <label v-if="editing" class="monet-check">
            <input type="checkbox" v-model="form.isActive" />
            {{ t('catalogue.active') }}
          </label>
          <div v-if="optionError" class="monet-notice monet-notice--error" role="alert">
            {{ optionError }}
            <button @click="loadOptions" type="button" class="monet-button monet-button--quiet">
              {{ t('common.reload') }}
            </button>
          </div>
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
            :disabled="!form.name.trim() || loadingOptions || !!optionError || saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </form>
    </UiDialog>
    <MergeProductsDialog
      v-if="mergeSource"
      :source="mergeSource"
      @close="mergeSource = null"
      @merged="merged"
    />
  </section>
</template>
