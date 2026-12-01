<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  PRICE_ALERT_DIRECTIONS,
  PRICE_ALERT_RULE_KINDS,
  type PriceAlertDirection,
  type PriceAlertRule,
  type PriceAlertRuleKind,
} from '@/api/priceAlerts'
import { PRODUCT_UNITS, type Category, type ProductUnit } from '@/api/types'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { categoryPaths } from '@/utils/categories'
import { errorText } from '@/utils/errors'

const props = defineProps<{
  modelValue: boolean
  editing?: PriceAlertRule | null
  fixedProduct?: { id: string; name: string; defaultUnit?: ProductUnit | null } | null
  products?: { id: string; name: string }[]
  categories?: Category[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [rule: PriceAlertRule]
}>()

const { t, locale } = useI18n()

type ScopeKind = 'product' | 'category'
const scope = ref<ScopeKind>('product')
const form = reactive({
  kind: 'MAX_PRICE' as PriceAlertRuleKind,
  productId: null as string | null,
  categoryId: null as string | null,
  unit: 'KG' as ProductUnit,
  targetUnitPrice: '',
  thresholdPercent: '15',
  direction: 'UP' as PriceAlertDirection,
})

const saving = ref(false)
const error = ref('')

const open = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
})

const scopeChoices = computed<{ value: ScopeKind; title: string }[]>(() => [
  { value: 'product', title: t('priceAlerts.scopeProduct') },
  { value: 'category', title: t('priceAlerts.scopeCategory') },
])

const kindChoices = computed(() =>
  PRICE_ALERT_RULE_KINDS.map((value) => ({ value, title: t(`priceAlerts.kinds.${value}`) })),
)
const unitChoices = computed(() =>
  PRODUCT_UNITS.map((value) => ({ value, title: t(`catalogue.units.${value}`) })),
)
const directionChoices = computed(() =>
  PRICE_ALERT_DIRECTIONS.map((value) => ({ value, title: t(`priceAlerts.directions.${value}`) })),
)
const productChoices = computed(() => (props.products ?? []).map(({ id, name }) => ({ value: id, title: name })))
const categoryChoices = computed(() => categoryPaths(props.categories ?? [], locale.value))

watch(
  () => props.modelValue,
  (isOpen) => {
    if (!isOpen) return
    error.value = ''
    if (props.editing) {
      scope.value = props.editing.productId ? 'product' : 'category'
      form.kind = props.editing.kind
      form.productId = props.editing.productId
      form.categoryId = props.editing.categoryId
      form.unit = props.editing.unit ?? 'KG'
      form.targetUnitPrice = props.editing.targetUnitPrice ? props.editing.targetUnitPrice.replace(/0+$/, '').replace(/\.$/, '') : ''
      form.thresholdPercent = props.editing.thresholdPercent ? String(props.editing.thresholdPercent) : '15'
      form.direction = props.editing.direction ?? 'UP'
    } else {
      scope.value = props.fixedProduct ? 'product' : 'product'
      form.kind = 'MAX_PRICE'
      form.productId = props.fixedProduct?.id ?? null
      form.categoryId = null
      form.unit = props.fixedProduct?.defaultUnit ?? 'KG'
      form.targetUnitPrice = ''
      form.thresholdPercent = '15'
      form.direction = 'UP'
    }
  },
)

const needsTarget = computed(() => form.kind === 'MAX_PRICE' || form.kind === 'MIN_PRICE')
const needsPercent = computed(() => form.kind === 'PERCENT_CHANGE')

const canSubmit = computed(() => {
  if (!props.editing) {
    if (scope.value === 'product' && !form.productId) return false
    if (scope.value === 'category' && !form.categoryId) return false
  }
  if (needsTarget.value) {
    const clean = form.targetUnitPrice.trim().replace(',', '.')
    if (!/^\d{1,10}(\.\d{1,4})?$/.test(clean) || Number(clean) <= 0) return false
  }
  if (needsPercent.value) {
    const pct = Number(form.thresholdPercent)
    if (!Number.isInteger(pct) || pct < 1 || pct > 1000) return false
  }
  return true
})

async function submit() {
  if (!canSubmit.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const fields = needsTarget.value
      ? {
          kind: form.kind,
          unit: form.unit,
          targetUnitPrice: form.targetUnitPrice.trim().replace(',', '.'),
          thresholdPercent: null,
          direction: null,
        }
      : needsPercent.value
        ? {
            kind: form.kind,
            unit: null,
            targetUnitPrice: null,
            thresholdPercent: Number(form.thresholdPercent),
            direction: form.direction,
          }
        : {
            kind: 'MUTE' as const,
            unit: null,
            targetUnitPrice: null,
            thresholdPercent: null,
            direction: null,
          }

    let saved: PriceAlertRule
    if (props.editing) {
      saved = await api<PriceAlertRule>('PUT', `/price-alerts/rules/${props.editing.id}`, {
        ...fields,
        updatedAt: props.editing.updatedAt,
      })
    } else {
      const payload: Record<string, unknown> = {
        kind: form.kind,
        ...(scope.value === 'product' ? { productId: form.productId } : { categoryId: form.categoryId }),
      }
      if (needsTarget.value) {
        payload.unit = form.unit
        payload.targetUnitPrice = form.targetUnitPrice.trim().replace(',', '.')
      } else if (needsPercent.value) {
        payload.thresholdPercent = Number(form.thresholdPercent)
        payload.direction = form.direction
      }
      saved = await api<PriceAlertRule>('POST', '/price-alerts/rules', payload)
    }
    emit('saved', saved)
    open.value = false
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiDialog
    v-model="open"
    :title="editing ? t('priceAlerts.editRule') : t('priceAlerts.addRule')"
    placement="editor"
  >
    <form class="monet-form" @submit.prevent="submit">
      <div class="monet-form__grid">
        <p v-if="fixedProduct" class="monet-muted">{{ fixedProduct.name }}</p>
        <template v-else-if="!editing">
          <UiSelect v-model="scope" :items="scopeChoices" :label="t('priceAlerts.scope')" />
          <UiPicker
            v-if="scope === 'product'"
            v-model="form.productId"
            :items="productChoices"
            :label="t('reporting.product')"
          />
          <UiPicker
            v-else
            v-model="form.categoryId"
            :items="categoryChoices"
            :label="t('reporting.categoryId')"
          />
        </template>

        <UiSelect v-model="form.kind" :items="kindChoices" :label="t('priceAlerts.ruleType')" />

        <template v-if="needsTarget">
          <UiInput
            v-model="form.targetUnitPrice"
            :label="t('priceAlerts.targetPrice')"
            inputmode="decimal"
            placeholder="12.50"
          />
          <UiSelect v-model="form.unit" :items="unitChoices" :label="t('priceAlerts.unit')" />
        </template>

        <template v-else-if="needsPercent">
          <UiInput
            v-model="form.thresholdPercent"
            :label="t('priceAlerts.thresholdPercent')"
            type="number"
            min="1"
            max="1000"
          />
          <UiSelect v-model="form.direction" :items="directionChoices" :label="t('priceAlerts.direction')" />
        </template>
      </div>

      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

      <footer class="monet-form__footer">
        <button type="button" class="monet-button" @click="open = false">{{ t('common.cancel') }}</button>
        <button type="submit" class="monet-button monet-button--primary" :disabled="!canSubmit || saving">
          {{ t('common.save') }}
        </button>
      </footer>
    </form>
  </UiDialog>
</template>
