<script setup lang="ts">
import { Camera, Plus, RefreshCw, Sparkles, Tag, Trash2 } from '@lucide/vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  batchCreateLeafletOffers,
  createLeafletOffer,
  deleteLeafletOffer,
  extractLeafletPreview,
  listLeafletMerchants,
  listLeafletOffers,
  syncLeafletFeed,
  type LeafletExtractPreviewResponse,
  type MerchantOption,
  type PromotionalOffer,
} from '@/api/leaflets'
import { PRODUCT_UNITS, type Product, type ProductUnit } from '@/api/types'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/utils/errors'
import { formatMoney } from '@/utils/money'

const props = defineProps<{ products: Product[] }>()
const emit = defineEmits<{ changed: [] }>()

const auth = useAuthStore()
const { t, locale } = useI18n()

const offers = ref<PromotionalOffer[]>([])
const merchants = ref<MerchantOption[]>([])
const feedConfigured = ref(false)
const loading = ref(false)
const syncing = ref(false)
const error = ref('')
const notice = ref('')

// Filters
const activeOnly = ref(true)
const matchingListsOnly = ref(false)
const filterMerchantId = ref<string | null>(null)

// Manual add dialog
const addOpen = ref(false)
const saving = ref(false)
const formError = ref('')
const today = () => new Date().toISOString().slice(0, 10)
const nextWeek = () => new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10)

const form = ref({
  merchantId: null as string | null,
  merchantName: '',
  productId: null as string | null,
  rawTitle: '',
  promoPrice: '',
  regularPrice: '',
  sizeAmount: '',
  sizeUnit: null as ProductUnit | null,
  loyaltyProgram: '',
  validFrom: today(),
  validTo: nextWeek(),
})

// AI photo extraction preview dialog
const aiOpen = ref(false)
const aiExtracting = ref(false)
const aiSaving = ref(false)
const aiError = ref('')
const aiPreview = ref<LeafletExtractPreviewResponse | null>(null)
const aiSelected = ref<Record<number, boolean>>({})
const aiMerchantName = ref('')
const aiValidFrom = ref(today())
const aiValidTo = ref(nextWeek())

const eur = (v: string) => formatMoney(v, 'EUR', locale.value)
const productOptions = computed(() => props.products.map((p) => ({ value: p.id, title: p.name })))
const merchantOptions = computed(() => merchants.value.map((m) => ({ value: m.id, title: m.name })))
const unitOptions = computed(() => PRODUCT_UNITS.map((u) => ({ value: u, title: t(`catalogue.units.${u}`) })))

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [res, shops] = await Promise.all([
      listLeafletOffers({
        activeOnly: activeOnly.value,
        matchingLists: matchingListsOnly.value,
        merchantId: filterMerchantId.value,
      }),
      listLeafletMerchants(),
    ])
    offers.value = res.items
    feedConfigured.value = res.feedConfigured
    merchants.value = shops
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    loading.value = false
  }
}

function openAddDialog(): void {
  formError.value = ''
  form.value = {
    merchantId: null,
    merchantName: '',
    productId: null,
    rawTitle: '',
    promoPrice: '',
    regularPrice: '',
    sizeAmount: '',
    sizeUnit: null,
    loyaltyProgram: '',
    validFrom: today(),
    validTo: nextWeek(),
  }
  addOpen.value = true
}

async function saveOffer(): Promise<void> {
  if (saving.value || !form.value.rawTitle.trim() || !form.value.promoPrice.trim()) return
  saving.value = true
  formError.value = ''
  try {
    await createLeafletOffer({
      merchantId: form.value.merchantId,
      merchantName: form.value.merchantId ? undefined : form.value.merchantName.trim() || undefined,
      productId: form.value.productId,
      rawTitle: form.value.rawTitle.trim(),
      promoPrice: form.value.promoPrice.trim(),
      regularPrice: form.value.regularPrice.trim() || null,
      sizeAmount: form.value.sizeAmount.trim() || null,
      sizeUnit: form.value.sizeAmount.trim() ? form.value.sizeUnit : null,
      loyaltyProgram: form.value.loyaltyProgram.trim() || null,
      validFrom: form.value.validFrom,
      validTo: form.value.validTo,
      source: 'MANUAL',
    })
    addOpen.value = false
    notice.value = t('leaflets.offerSaved')
    await load()
    emit('changed')
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

async function removeOffer(id: string): Promise<void> {
  error.value = ''
  try {
    await deleteLeafletOffer(id)
    await load()
    emit('changed')
  } catch (e) {
    error.value = errorText(e, t)
  }
}

function openAiDialog(): void {
  aiError.value = ''
  aiPreview.value = null
  aiSelected.value = {}
  aiMerchantName.value = ''
  aiValidFrom.value = today()
  aiValidTo.value = nextWeek()
  aiOpen.value = true
}

async function onLeafletFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  aiExtracting.value = true
  aiError.value = ''
  aiPreview.value = null
  try {
    const res = await extractLeafletPreview(file)
    aiPreview.value = res
    aiMerchantName.value = res.merchantName ?? ''
    aiValidFrom.value = res.validFrom
    aiValidTo.value = res.validTo
    const sel: Record<number, boolean> = {}
    res.offers.forEach((_o, i) => { sel[i] = true })
    aiSelected.value = sel
  } catch (e) {
    aiError.value = errorText(e, t)
  } finally {
    aiExtracting.value = false
    input.value = ''
  }
}

async function confirmAiOffers(): Promise<void> {
  const preview = aiPreview.value
  if (!preview || aiSaving.value) return
  const chosen = preview.offers.filter((_o, idx) => aiSelected.value[idx])
  if (!chosen.length || (!preview.merchantId && !aiMerchantName.value.trim())) {
    aiError.value = t('leaflets.aiConfirmIncomplete')
    return
  }
  aiSaving.value = true
  aiError.value = ''
  try {
    const res = await batchCreateLeafletOffers(
      chosen.map((o) => ({
        merchantId: preview.merchantId,
        merchantName: preview.merchantId ? undefined : aiMerchantName.value.trim(),
        productId: o.matchedProductId,
        rawTitle: o.rawTitle,
        promoPrice: o.promoPrice,
        regularPrice: o.regularPrice ?? null,
        quantity: o.quantity ?? '1',
        unit: o.unit ?? null,
        sizeAmount: o.sizeAmount ?? null,
        sizeUnit: o.sizeUnit ?? null,
        loyaltyProgram: o.loyaltyProgram ?? null,
        validFrom: aiValidFrom.value,
        validTo: aiValidTo.value,
        source: 'AI_LEAFLET',
      })),
    )
    aiOpen.value = false
    notice.value = t('leaflets.batchSaved', { count: res.createdCount })
    await load()
    emit('changed')
  } catch (e) {
    aiError.value = errorText(e, t)
  } finally {
    aiSaving.value = false
  }
}

async function handleSyncFeed(): Promise<void> {
  if (syncing.value) return
  syncing.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await syncLeafletFeed()
    notice.value = t('leaflets.syncResult', { created: res.created, updated: res.updated })
    await load()
    emit('changed')
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    syncing.value = false
  }
}

watch([activeOnly, matchingListsOnly, filterMerchantId], () => {
  void load()
})

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="monet-stack" :aria-label="t('leaflets.title')">
    <div class="monet-toolbar">
      <div class="monet-actions">
        <label class="monet-actions">
          <input v-model="activeOnly" type="checkbox" />
          <span>{{ t('leaflets.activeOnly') }}</span>
        </label>
        <label class="monet-actions">
          <input v-model="matchingListsOnly" type="checkbox" />
          <span>{{ t('leaflets.matchingListsOnly') }}</span>
        </label>
      </div>
      <div class="monet-actions">
        <button type="button" class="monet-button monet-button--primary" @click="openAddDialog">
          <Plus :size="16" aria-hidden="true" />
          {{ t('leaflets.addOffer') }}
        </button>
        <button type="button" class="monet-button" @click="openAiDialog">
          <Camera :size="16" aria-hidden="true" />
          {{ t('leaflets.uploadPhotoAi') }}
        </button>
        <button
          v-if="auth.isAdmin && feedConfigured"
          type="button"
          class="monet-button"
          :disabled="syncing"
          :aria-busy="syncing"
          @click="handleSyncFeed"
        >
          <RefreshCw :size="16" aria-hidden="true" />
          {{ t('leaflets.syncFeed') }}
        </button>
      </div>
    </div>

    <div v-if="merchants.length" class="merchant-filter">
      <UiPicker
        v-model="filterMerchantId"
        :label="t('shopping.shop')"
        :items="merchantOptions"
        clearable
      />
    </div>

    <div v-if="notice" class="monet-notice monet-notice--success" role="status">{{ notice }}</div>
    <div v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</div>
    <progress v-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>

    <div v-else-if="offers.length" class="monet-table-scroll" role="region" tabindex="0" :aria-label="t('leaflets.title')">
      <table class="monet-table">
        <thead>
          <tr>
            <th scope="col">{{ t('shopping.shop') }}</th>
            <th scope="col">{{ t('leaflets.offerTitle') }}</th>
            <th scope="col" class="monet-align-end">{{ t('leaflets.promoPrice') }}</th>
            <th scope="col">{{ t('leaflets.validity') }}</th>
            <th scope="col"><span class="monet-visually-hidden">{{ t('common.delete') }}</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="offer in offers" :key="offer.id">
            <td>
              <strong>{{ offer.merchantName }}</strong>
              <span v-if="offer.loyaltyProgram" class="monet-status offer-pill">{{ offer.loyaltyProgram }}</span>
            </td>
            <td>
              <div><strong>{{ offer.rawTitle }}</strong></div>
              <div class="monet-actions">
                <span v-if="offer.productName" class="monet-muted">{{ offer.productName }}</span>
                <span v-if="offer.matchingListNames.length" class="monet-status">
                  <Tag :size="12" aria-hidden="true" />
                  {{ t('leaflets.onListBadge', { lists: offer.matchingListNames.join(', ') }) }}
                </span>
                <span v-if="offer.hitsMinPriceAlert" class="monet-status">
                  <Sparkles :size="12" aria-hidden="true" />
                  {{ t('leaflets.bargainBadge') }}
                </span>
              </div>
            </td>
            <td class="monet-align-end monet-number">
              <strong>{{ eur(offer.promoPrice) }}</strong>
              <span v-if="offer.regularPrice" class="monet-muted regular-price">{{ eur(offer.regularPrice) }}</span>
              <div v-if="offer.normalizedUnitPrice && offer.normalizedUnit" class="monet-muted">
                {{ offer.normalizedUnitPrice }} € / {{ t(`catalogue.units.${offer.normalizedUnit}`) }}
              </div>
            </td>
            <td class="monet-number">{{ offer.validFrom }} – {{ offer.validTo }}</td>
            <td class="monet-align-end">
              <button
                type="button"
                class="monet-icon-button monet-button--quiet"
                :aria-label="t('common.delete')"
                @click="removeOffer(offer.id)"
              >
                <Trash2 :size="16" aria-hidden="true" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="!error" class="monet-muted">{{ t('leaflets.empty') }}</p>

    <UiDialog v-model="addOpen" :title="t('leaflets.addOffer')" placement="editor" :busy="saving">
      <form class="monet-form" @submit.prevent="saveOffer">
        <UiPicker v-model="form.merchantId" :label="t('shopping.shop')" :items="merchantOptions" clearable />
        <UiInput
          v-if="!form.merchantId"
          v-model="form.merchantName"
          :label="t('leaflets.newShopName')"
          maxlength="200"
        />
        <UiPicker v-model="form.productId" :label="t('catalogue.product')" :items="productOptions" clearable />
        <UiInput v-model="form.rawTitle" :label="t('leaflets.offerTitle')" maxlength="200" autofocus />
        <div class="monet-form__grid">
          <UiInput v-model="form.promoPrice" :label="t('leaflets.promoPrice')" inputmode="decimal" />
          <UiInput v-model="form.regularPrice" :label="t('leaflets.regularPrice')" inputmode="decimal" />
        </div>
        <div class="monet-form__grid">
          <UiInput v-model="form.sizeAmount" :label="t('leaflets.sizeAmount')" inputmode="decimal" />
          <UiSelect v-model="form.sizeUnit" :label="t('shopping.unit')" :items="unitOptions" :empty="t('common.none')" />
        </div>
        <UiInput v-model="form.loyaltyProgram" :label="t('leaflets.loyaltyProgram')" maxlength="60" placeholder="Clubcard / Lidl Plus" />
        <div class="monet-form__grid">
          <UiInput v-model="form.validFrom" type="date" :label="t('leaflets.validFrom')" />
          <UiInput v-model="form.validTo" type="date" :label="t('leaflets.validTo')" />
        </div>
        <p v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</p>
        <footer class="monet-form__footer">
          <button type="button" class="monet-button" :disabled="saving" @click="addOpen = false">{{ t('common.cancel') }}</button>
          <button
            type="submit"
            class="monet-button monet-button--primary"
            :disabled="saving || !form.rawTitle.trim() || !form.promoPrice.trim() || (!form.merchantId && !form.merchantName.trim())"
            :aria-busy="saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </form>
    </UiDialog>

    <UiDialog v-model="aiOpen" :title="t('leaflets.uploadPhotoAi')" placement="editor" wide :busy="aiExtracting || aiSaving">
      <div class="monet-stack">
        <p class="monet-muted">{{ t('leaflets.aiHint') }}</p>
        <input type="file" accept="image/jpeg,image/png,image/webp" :disabled="aiExtracting || aiSaving" @change="onLeafletFileSelected" />
        <progress v-if="aiExtracting" class="monet-progress" :aria-label="t('common.loading')"></progress>
        <p v-if="aiError" class="monet-notice monet-notice--error" role="alert">{{ aiError }}</p>

        <template v-if="aiPreview">
          <div class="monet-form__grid">
            <UiInput v-model="aiMerchantName" :label="t('shopping.shop')" maxlength="200" />
            <UiInput v-model="aiValidFrom" type="date" :label="t('leaflets.validFrom')" />
            <UiInput v-model="aiValidTo" type="date" :label="t('leaflets.validTo')" />
          </div>
          <ul class="monet-list" role="list">
            <li v-for="(item, idx) in aiPreview.offers" :key="idx" class="monet-toolbar">
              <label class="monet-actions">
                <input v-model="aiSelected[idx]" type="checkbox" />
                <span>
                  <strong>{{ item.rawTitle }}</strong>
                  <span v-if="item.loyaltyProgram" class="monet-status offer-pill">{{ item.loyaltyProgram }}</span>
                  <span v-if="item.matchedProductName" class="monet-muted"> → {{ item.matchedProductName }}</span>
                </span>
              </label>
              <strong class="monet-number">{{ eur(item.promoPrice) }}</strong>
            </li>
          </ul>
          <footer class="monet-form__footer">
            <button type="button" class="monet-button" :disabled="aiSaving" @click="aiOpen = false">{{ t('common.cancel') }}</button>
            <button
              type="button"
              class="monet-button monet-button--primary"
              :disabled="aiSaving || !aiPreview.offers.length"
              :aria-busy="aiSaving"
              @click="confirmAiOffers"
            >
              {{ t('leaflets.confirmImport') }}
            </button>
          </footer>
        </template>
      </div>
    </UiDialog>
  </section>
</template>

<style scoped>
.merchant-filter { max-width: 20rem; }
.offer-pill { margin-inline-start: 0.4rem; }
.regular-price { text-decoration: line-through; margin-inline-start: 0.4rem; font-size: 0.85em; }
</style>
