<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { api, ApiError } from '@/api/client'
import type { CatalogueProduct, Category, Page, ProductDetail, ProductUnit, ProductVariant } from '@/api/types'
import { inboxChanged } from '@/utils/inboxUpdates'
import { errorText } from '@/utils/errors'
import { devicePreference, rememberOnDevice } from '@/utils/devicePreferences'
import { categoryName, categoryPaths } from '@/utils/categories'
import { useAuthStore } from '@/stores/auth'

type Scope = 'SHOP' | 'GLOBAL'
interface Suggestion {
  id: string
  productName: string
  productId?: string
  productVariantId?: string
  categoryId?: string
  categoryName?: string
  categoryNameSk?: string
  categoryNameEn?: string
  parentCategoryName?: string
  defaultUnit?: string
  variant?: { name: string; sizeAmount: string; sizeUnit: string }
  confidence: number
}
interface SuggestionPreview {
  aiEnabled: boolean
  suggestion: Suggestion | null
}
interface Preview extends SuggestionPreview {
  revision: string
  rawName: string
  shop: string | null
  quantity: string
  unit: string | null
  productId: string | null
  variantId: string | null
  lines: { id: string; name: string; shop: string | null; date: string | null; booked: boolean; open: boolean }[]
}

const props = defineProps<{ itemId: string; remaining?: number }>()
const emit = defineEmits<{ saved: []; skipped: [] }>()
const { t, locale } = useI18n()
const auth = useAuthStore()
const scope = ref<Scope>('SHOP')
const history = ref(false)
const search = ref('')
const searchEdited = ref(false)
const results = ref<CatalogueProduct[]>([])
const categories = ref<Category[]>([])
const chosen = ref<CatalogueProduct | null>(null)
const variantId = ref<string | null>(null)
const variants = ref<ProductVariant[]>([])
const categoryId = ref<string | null>(null)
const newName = ref('')
const addVariant = ref(false)
const variantName = ref('')
const variantSizeAmount = ref('1')
const variantSizeUnit = ref<ProductUnit>('PIECE')
const preview = ref<Preview | null>(null)
const busy = ref(false)
const checking = ref(false)
const finding = ref(false)
const productLoading = ref(false)
const error = ref('')
const storageKey = `monet.classification.categories.${auth.user?.id}`
const recent = ref(devicePreference<string[]>(storageKey, []))

const DECIMAL_12_3 = /^\d{1,9}(?:[.,]\d{1,3})?$/
const unitOptions = computed(() =>
  (['KG', 'L', 'PIECE'] as const).map((unit) => ({ value: unit, title: t(`catalogue.units.${unit}`) })),
)
const url = computed(() => `/receipt-items/${props.itemId}/classification`)
const categoryOptions = computed(() => {
  const options = categoryPaths(categories.value, locale.value)
  const sorted = [...options].sort((a, b) => a.title.localeCompare(b.title, locale.value))
  return [...recent.value.flatMap((id) => options.filter((option) => option.value === id)),
    ...sorted.filter((option) => !recent.value.includes(option.value))]
})
const normalized = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')
const existing = computed(() => results.value.find((p) => normalized(p.name) === normalized(search.value)))
const pending = computed(() => preview.value?.lines.filter((line) => line.open) ?? [])
const settled = computed(() => preview.value?.lines.filter((line) => !line.open) ?? [])
const validNewVariant = computed(() => {
  if (!addVariant.value) return true
  const size = variantSizeAmount.value.trim()
  return Boolean(variantName.value.trim()) && DECIMAL_12_3.test(size) && /[1-9]/.test(size)
})
const canSave = computed(() => preview.value && !checking.value && !productLoading.value &&
  (chosen.value || (newName.value && categoryId.value)) && validNewVariant.value)

function resetNewVariant(): void {
  addVariant.value = false
  variantName.value = ''
  variantSizeAmount.value = '1'
  variantSizeUnit.value = 'PIECE'
}

let previewRequest = 0
async function loadPreview(): Promise<Preview | null> {
  const request = ++previewRequest
  checking.value = true
  preview.value = null
  try {
    const result = await api<Preview>('GET', `${url.value}?scope=${scope.value}&history=${history.value}`)
    if (request !== previewRequest) return null
    preview.value = result
    return result
  } catch (e) {
    if (request === previewRequest) error.value = errorText(e, t)
    return null
  } finally {
    if (request === previewRequest) checking.value = false
  }
}

let productRequest = 0
async function choose(p: CatalogueProduct, keepDraftVariant = false): Promise<void> {
  const request = ++productRequest
  chosen.value = p
  newName.value = ''
  if (!keepDraftVariant) resetNewVariant()
  categoryId.value = p.category?.deletedAt ? null : p.categoryId
  variantId.value = p.id === preview.value?.productId ? preview.value.variantId : null
  variants.value = []
  productLoading.value = true
  try {
    const result = await api<ProductDetail>('GET', `/products/${p.id}`)
    if (request === productRequest) variants.value = result.variants
  } catch (e) {
    if (request === productRequest) error.value = errorText(e, t)
  } finally {
    if (request === productRequest) productLoading.value = false
  }
}

function create(category: string | null = null, keepDraftVariant = false): void {
  if (existing.value) {
    void choose(existing.value, keepDraftVariant)
    return
  }
  productRequest++
  productLoading.value = false
  chosen.value = null
  newName.value = search.value.trim()
  categoryId.value = category
  if (!keepDraftVariant) resetNewVariant()
}

watch(search, (text, _, onCleanup) => {
  let current = true
  finding.value = true
  results.value = []
  const timer = setTimeout(async () => {
    try {
      const query = new URLSearchParams({ pageSize: '20', search: text.trim().replace(/\s+/g, ' ') })
      const page = await api<Page<CatalogueProduct>>('GET', `/products?${query}`)
      if (current) results.value = page.items
    } catch (e) {
      if (current) error.value = errorText(e, t)
    } finally {
      if (current) finding.value = false
    }
  }, 160)
  onCleanup(() => { current = false; clearTimeout(timer) })
}, { immediate: true })

async function initialize(): Promise<void> {
  const result = await loadPreview()
  if (!result || searchEdited.value) return
  if (!result.productId) {
    search.value = result.suggestion?.productName || result.rawName
    return
  }
  try {
    const product = await api<ProductDetail>('GET', '/products/' + result.productId)
    if (!searchEdited.value) await choose(product)
  } catch (e) {
    error.value = errorText(e, t)
  }
}

watch([scope, history], () => { void loadPreview() })
watch(() => Boolean(preview.value?.aiEnabled) && !history.value, (enabled, _previous, onCleanup) => {
  if (!enabled) return
  let active = true
  let timer: ReturnType<typeof setTimeout>
  async function refresh(): Promise<void> {
    const current = preview.value
    if (current && !busy.value && !checking.value) {
      try {
        const result = await api<SuggestionPreview>('GET', `${url.value}/suggestion`)
        if (active && preview.value === current && !busy.value) preview.value = { ...current, ...result }
      } catch {
        // The next refresh can recover while the manual form stays usable.
      }
    }
    if (active) timer = setTimeout(refresh, 5_000)
  }
  timer = setTimeout(refresh, 5_000)
  onCleanup(() => { active = false; clearTimeout(timer) })
})
void initialize()
void api<Category[]>('GET', '/categories').then((data) => { categories.value = data }).catch((e: unknown) => {
  error.value = errorText(e, t)
})

async function save(suggestionId?: string): Promise<void> {
  if (!preview.value || busy.value || (!suggestionId && !canSave.value)) return
  error.value = ''
  busy.value = true
  try {
    const draftVariant = !suggestionId && addVariant.value
      ? {
          name: variantName.value.trim(),
          sizeAmount: variantSizeAmount.value.trim().replace(',', '.'),
          sizeUnit: variantSizeUnit.value,
        }
      : undefined
    const selection = suggestionId ? { suggestionId } : {
      ...(chosen.value
        ? { productId: chosen.value.id, ...(draftVariant ? { newVariant: draftVariant } : { variantId: variantId.value }) }
        : { newProductName: newName.value, ...(draftVariant ? { newVariant: draftVariant } : {}) }),
      ...(categoryId.value ? { categoryId: categoryId.value } : {}),
    }
    await api('POST', url.value, {
      ...selection, revision: preview.value.revision, scope: scope.value, history: history.value,
    })
    if (!suggestionId && categoryId.value) {
      recent.value = [categoryId.value, ...recent.value.filter((id) => id !== categoryId.value)].slice(0, 5)
      rememberOnDevice(storageKey, recent.value)
    }
    inboxChanged()
    emit('saved')
  } catch (e) {
    error.value = errorText(e, t)
    if (e instanceof ApiError && e.code === 'CLASSIFICATION_PREVIEW_CHANGED') await loadPreview()
    if (e instanceof ApiError && e.code === 'CLASSIFICATION_PRODUCT_EXISTS') {
      search.value = newName.value || preview.value?.suggestion?.productName || search.value
    }
  } finally {
    busy.value = false
  }
}

async function reject(id: string): Promise<void> {
  busy.value = true
  error.value = ''
  try {
    await api('POST', `/inbox/${id}/dismiss`)
    inboxChanged()
    await loadPreview()
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    busy.value = false
  }
}

function prefillVariant(variant?: { name: string; sizeAmount: string; sizeUnit: string }): void {
  if (!variant) {
    resetNewVariant()
    return
  }
  addVariant.value = true
  variantId.value = null
  variantName.value = variant.name
  variantSizeAmount.value = variant.sizeAmount
  variantSizeUnit.value = (['KG', 'L', 'PIECE'].includes(variant.sizeUnit) ? variant.sizeUnit : 'PIECE') as ProductUnit
}

async function editSuggestion(suggestion: Suggestion): Promise<void> {
  search.value = suggestion.productName
  prefillVariant(suggestion.variant)
  if (!suggestion.productId) {
    create(suggestion.categoryId ?? null, Boolean(suggestion.variant))
    return
  }
  busy.value = true
  error.value = ''
  try {
    await choose(await api<ProductDetail>('GET', `/products/${suggestion.productId}`), Boolean(suggestion.variant))
    if (variants.value.some(({ id }) => id === suggestion.productVariantId)) {
      resetNewVariant()
      variantId.value = suggestion.productVariantId ?? null
    }
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiDialog :model-value="true" :title="t('classification.title')" :busy="busy" placement="editor" @update:model-value="emit('skipped')">
    <form class="monet-form" @submit.prevent="save()">
      <p v-if="preview" class="monet-muted monet-number">
        {{ [preview.rawName, preview.shop, [preview.quantity, preview.unit ? t('catalogue.units.' + preview.unit) : ''].filter(Boolean).join(' ')].filter(Boolean).join(' · ') }}
      </p>
      <p v-if="remaining" class="monet-muted">{{ t('classification.remaining', remaining) }}</p>
      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

      <UiInput :model-value="search" :label="t('classification.search')" type="search" :disabled="busy"
        autofocus maxlength="200" @update:model-value="searchEdited = true; search = $event" />

      <div v-if="preview?.suggestion && !history" class="monet-notice monet-stack">
        <div role="status">
          <p>{{ t('classification.suggestion', { name: preview.suggestion.productName, confidence: Math.round(preview.suggestion.confidence * 100) }) }}</p>
          <p v-if="preview.suggestion.variant">
            {{ t('classification.suggestedVariant', { variant: preview.suggestion.variant.name }) }}
          </p>
          <p v-if="preview.suggestion.categoryName || preview.suggestion.categoryNameSk || preview.suggestion.categoryNameEn">
            {{ t(preview.suggestion.categoryId ? 'classification.suggestedCategory' : 'classification.suggestedNewCategory', {
              category: locale === 'sk'
                ? (preview.suggestion.categoryNameSk ?? preview.suggestion.categoryName ?? preview.suggestion.categoryNameEn)
                : (preview.suggestion.categoryNameEn ?? preview.suggestion.categoryName ?? preview.suggestion.categoryNameSk),
            }) }}
          </p>
        </div>
        <div class="monet-actions">
          <button type="button" class="monet-button" :disabled="busy || !preview.lines.some(line => line.id === itemId)"
            @click="save(preview.suggestion.id)">{{ t('classification.approve') }}</button>
          <button type="button" class="monet-button" :disabled="busy"
            @click="editSuggestion(preview.suggestion)">{{ t('classification.editSuggestion') }}</button>
          <button type="button" class="monet-button monet-button--danger" :disabled="busy"
            @click="reject(preview.suggestion.id)">{{ t('classification.reject') }}</button>
        </div>
      </div>

      <p v-if="finding" class="monet-muted" role="status">{{ t('common.loading') }}</p>
      <ul v-if="results.length || (search.trim() && !finding && !existing)" class="monet-list monet-action-list" role="list">
        <li v-for="product in results" :key="product.id">
          <button type="button" class="monet-button monet-button--quiet classification-choice" :aria-pressed="chosen?.id === product.id"
            :disabled="busy" @click="choose(product)">
            <span>{{ product.name }}</span>
            <small class="monet-muted">{{ [product.brand?.name, product.category && categoryName(product.category, locale)].filter(Boolean).join(' · ') }}</small>
          </button>
        </li>
        <li v-if="search.trim() && !finding && !existing">
          <button type="button" class="monet-button monet-button--quiet" :aria-pressed="Boolean(newName && newName === search.trim())"
            :disabled="busy" @click="create()">{{ t('classification.create', { name: search.trim() }) }}</button>
        </li>
      </ul>
      <div v-if="chosen || newName" class="monet-panel monet-stack">
        <strong>{{ chosen?.name ?? newName }}</strong>
        <UiPicker v-model="categoryId" :items="categoryOptions" :label="t('catalogue.category')" :disabled="busy" :clearable="!chosen?.categoryId" />
        <UiSelect v-if="variants.length && !addVariant" v-model="variantId" :items="variants.map(({ id, name }) => ({ value: id, title: name }))"
          :label="t('receipts.detail.variant')" :disabled="busy" :empty="t('common.none')" />
        <label class="monet-check">
          <input v-model="addVariant" type="checkbox" :disabled="busy" @change="addVariant && (variantId = null)" />
          {{ t('classification.addNewVariant') }}
        </label>
        <div v-if="addVariant" class="monet-stack">
          <UiInput v-model="variantName" :label="t('classification.variantName')" :disabled="busy" maxlength="100" />
          <UiInput v-model="variantSizeAmount" :label="t('classification.variantSize')" inputmode="decimal" :disabled="busy" />
          <UiSelect v-model="variantSizeUnit" :items="unitOptions" :label="t('classification.variantUnit')" :disabled="busy" />
        </div>
      </div>

      <fieldset class="monet-options" :disabled="busy">
        <legend>{{ t('classification.scope') }}</legend>
        <label class="monet-check"><input v-model="scope" type="radio" value="SHOP" />{{ t('classification.shop') }}</label>
        <label class="monet-check"><input v-model="scope" type="radio" value="GLOBAL" />{{ t('classification.global') }}</label>
      </fieldset>
      <label class="monet-check"><input v-model="history" type="checkbox" :disabled="busy" />{{ t('classification.history') }}</label>
      <p v-if="checking" class="monet-muted" role="status">{{ t('common.loading') }}</p>
      <div v-else-if="preview" class="monet-panel monet-stack" aria-live="polite">
        <p>{{ t('classification.open', { count: pending.length, booked: pending.filter(line => line.booked).length }) }}</p>
        <p v-if="settled.length">{{ t('classification.settled', { count: settled.length }) }}</p>
        <p v-if="scope === 'GLOBAL'" class="monet-muted">{{ t('classification.fallback') }}</p>
        <details v-if="preview.lines.length">
          <summary>{{ t('classification.matches') }}</summary>
          <ul class="monet-list" role="list">
            <li v-for="line in preview.lines" :key="line.id">
              {{ [line.name, line.shop, line.date, t(line.open ? 'classification.pending' : 'classification.linked')].filter(Boolean).join(' · ') }}
            </li>
          </ul>
        </details>
      </div>
      <footer class="monet-form__footer">
        <button type="button" class="monet-button" :disabled="busy" @click="emit('skipped')">{{ t('classification.skip') }}</button>
        <button type="submit" class="monet-button monet-button--primary" :disabled="busy || !canSave" :aria-busy="busy">
          {{ t(history ? 'classification.applyHistory' : 'common.save') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>

<style scoped>
.classification-choice { flex-direction: column; align-items: start; gap: 0.125rem; }
</style>
