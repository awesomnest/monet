<script setup lang="ts">
import { Bell, Pencil, Plus, Trash2 } from '@lucide/vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { PriceAlertRule, PriceAlertTrigger, PriceAlertTriggersPage } from '@/api/priceAlerts'
import type { Category, Product } from '@/api/types'
import PriceAlertRuleDialog from '@/components/PriceAlertRuleDialog.vue'
import UiPagination from '@/components/ui/UiPagination.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { errorText } from '@/utils/errors'

const props = defineProps<{ categories: Category[] }>()
const { t, locale } = useI18n()

const rules = ref<PriceAlertRule[]>([])
const triggers = ref<PriceAlertTriggersPage | null>(null)
const products = ref<{ id: string; name: string }[]>([])
const loadingRules = ref(false)
const loadingTriggers = ref(false)
const error = ref('')
const statusFilter = ref<'ALL' | 'OPEN' | 'RESOLVED' | 'DISMISSED'>('ALL')
const page = ref(1)

const dialogOpen = ref(false)
const editingRule = ref<PriceAlertRule | null>(null)
const busyId = ref<string | null>(null)

const statusChoices = computed(() => [
  { value: 'ALL' as const, title: t('transactions.filterAll') },
  { value: 'OPEN' as const, title: t('priceAlerts.statuses.OPEN') },
  { value: 'RESOLVED' as const, title: t('priceAlerts.statuses.RESOLVED') },
  { value: 'DISMISSED' as const, title: t('priceAlerts.statuses.DISMISSED') },
])

const priceFormat = computed(
  () =>
    new Intl.NumberFormat(locale.value === 'sk' ? 'sk-SK' : 'en-GB', {
      style: 'currency',
      currency: 'EUR',
      maximumFractionDigits: 4,
    }),
)
const moneyPrice = (value: string) => priceFormat.value.format(value as unknown as number)

async function loadRules() {
  loadingRules.value = true
  error.value = ''
  try {
    rules.value = await api<PriceAlertRule[]>('GET', '/price-alerts/rules')
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loadingRules.value = false
  }
}

async function loadProducts() {
  try {
    const res = await api<{ items: Product[] }>('GET', '/products?page=1&pageSize=100')
    products.value = res.items.map((p) => ({
      id: p.id,
      name: p.brand ? `${p.brand.name} · ${p.name}` : p.name,
    }))
  } catch {
    // non-fatal; user can still create category rules
  }
}

async function loadTriggers() {
  loadingTriggers.value = true
  try {
    const params = new URLSearchParams({
      status: statusFilter.value,
      page: String(page.value),
      pageSize: '20',
    })
    triggers.value = await api<PriceAlertTriggersPage>('GET', `/price-alerts/triggers?${params}`)
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loadingTriggers.value = false
  }
}

onMounted(() => {
  void loadRules()
  void loadProducts()
})

watch([statusFilter, page], () => {
  void loadTriggers()
}, { immediate: true })

watch(statusFilter, () => {
  page.value = 1
})

function openCreate() {
  editingRule.value = null
  dialogOpen.value = true
}

function openEdit(rule: PriceAlertRule) {
  editingRule.value = rule
  dialogOpen.value = true
}

function onSaved() {
  void loadRules()
}

async function toggleActive(rule: PriceAlertRule) {
  busyId.value = rule.id
  error.value = ''
  try {
    await api<PriceAlertRule>('PUT', `/price-alerts/rules/${rule.id}`, {
      isActive: !rule.isActive,
      updatedAt: rule.updatedAt,
    })
    await loadRules()
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    busyId.value = null
  }
}

async function removeRule(rule: PriceAlertRule) {
  busyId.value = rule.id
  error.value = ''
  try {
    await api('DELETE', `/price-alerts/rules/${rule.id}?${new URLSearchParams({ updatedAt: rule.updatedAt })}`)
    await loadRules()
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    busyId.value = null
  }
}

function ruleTargetName(rule: PriceAlertRule): string {
  if (rule.product) {
    return rule.product.brandName ? `${rule.product.brandName} · ${rule.product.name}` : rule.product.name
  }
  if (rule.category) {
    return locale.value === 'sk' ? rule.category.nameSk : rule.category.nameEn
  }
  return t('common.none')
}

function ruleConditionText(rule: PriceAlertRule): string {
  if ((rule.kind === 'MAX_PRICE' || rule.kind === 'MIN_PRICE') && rule.targetUnitPrice && rule.unit) {
    const unit = t(`catalogue.units.${rule.unit}`)
    return t(`priceAlerts.summary.${rule.kind}`, { price: moneyPrice(rule.targetUnitPrice), unit })
  }
  if (rule.kind === 'PERCENT_CHANGE' && rule.thresholdPercent && rule.direction) {
    return t(`priceAlerts.summary.PERCENT_CHANGE_${rule.direction}`, { pct: rule.thresholdPercent })
  }
  return t('priceAlerts.summary.MUTE')
}

function triggerDetail(trigger: PriceAlertTrigger): string {
  if (!trigger.unitPrice || !trigger.unit) return t('priceAlerts.triggerFallback')
  const unit = t(`catalogue.units.${trigger.unit}`)
  const price = moneyPrice(trigger.unitPrice)
  if (trigger.ruleKind === 'MAX_PRICE' && trigger.targetUnitPrice) {
    return t('priceAlerts.triggerMax', { price, unit, target: moneyPrice(trigger.targetUnitPrice) })
  }
  if (trigger.ruleKind === 'MIN_PRICE' && trigger.targetUnitPrice) {
    return t('priceAlerts.triggerMin', { price, unit, target: moneyPrice(trigger.targetUnitPrice) })
  }
  if (trigger.medianUnitPrice) {
    return t('priceAlerts.triggerMedian', { price, unit, median: moneyPrice(trigger.medianUnitPrice) })
  }
  return `${price} / ${unit}`
}
</script>

<template>
  <section class="price-alerts">
    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>

    <section class="pa-section">
      <div class="monet-toolbar">
        <h2><Bell :size="18" aria-hidden="true" /> {{ t('priceAlerts.rulesHeading') }}</h2>
        <button type="button" class="monet-button monet-button--primary" @click="openCreate">
          <Plus :size="16" aria-hidden="true" />{{ t('priceAlerts.addRule') }}
        </button>
      </div>
      <p class="monet-muted pa-hint">{{ t('priceAlerts.precedenceHint') }}</p>

      <p v-if="loadingRules" class="monet-muted" role="status">{{ t('common.loading') }}</p>
      <p v-else-if="!rules.length" class="monet-muted">{{ t('priceAlerts.noRules') }}</p>
      <ul v-else class="pa-list" role="list">
        <li v-for="rule in rules" :key="rule.id" class="pa-row" :class="{ paused: !rule.isActive }">
          <div class="pa-row__main">
            <span class="pa-row__title">
              <RouterLink
                v-if="rule.productId"
                :to="{ name: 'product-prices', params: { id: rule.productId } }"
                class="report-link"
              >
                {{ ruleTargetName(rule) }}
              </RouterLink>
              <strong v-else>{{ ruleTargetName(rule) }}</strong>
              <span class="pa-badge">{{ rule.productId ? t('priceAlerts.scopeProduct') : t('priceAlerts.scopeCategory') }}</span>
              <span v-if="!rule.isActive" class="monet-muted">({{ t('priceAlerts.paused') }})</span>
            </span>
            <span class="monet-muted pa-row__meta">{{ ruleConditionText(rule) }}</span>
          </div>
          <div class="pa-row__actions">
            <button
              type="button"
              class="monet-button monet-button--quiet"
              :disabled="busyId === rule.id"
              @click="toggleActive(rule)"
            >
              {{ rule.isActive ? t('priceAlerts.pause') : t('priceAlerts.resume') }}
            </button>
            <button
              type="button"
              class="monet-button monet-button--quiet"
              :aria-label="t('priceAlerts.editRule')"
              @click="openEdit(rule)"
            >
              <Pencil :size="15" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="monet-button monet-button--quiet"
              :disabled="busyId === rule.id"
              :aria-label="t('common.delete')"
              @click="removeRule(rule)"
            >
              <Trash2 :size="15" aria-hidden="true" />
            </button>
          </div>
        </li>
      </ul>
    </section>

    <section class="pa-section">
      <div class="monet-toolbar">
        <h2>{{ t('priceAlerts.triggersHeading') }}</h2>
        <div class="pa-filter">
          <UiSelect v-model="statusFilter" :items="statusChoices" :label="t('priceAlerts.statusLabel')" />
        </div>
      </div>

      <p v-if="loadingTriggers" class="monet-muted" role="status">{{ t('common.loading') }}</p>
      <p v-else-if="!triggers?.items.length" class="monet-muted">{{ t('priceAlerts.noTriggers') }}</p>
      <template v-else>
        <ul class="pa-list" role="list">
          <li v-for="trigger in triggers.items" :key="trigger.id" class="pa-row">
            <div class="pa-row__main">
              <span class="pa-row__title">
                <RouterLink
                  v-if="trigger.productId"
                  :to="{ name: 'product-prices', params: { id: trigger.productId } }"
                  class="report-link"
                >
                  {{ trigger.brandName ? `${trigger.brandName} · ${trigger.productName}` : trigger.productName }}
                </RouterLink>
                <strong v-else>{{ trigger.productName ?? t('common.none') }}</strong>
                <span class="pa-badge" :class="`pa-status--${trigger.status.toLowerCase()}`">
                  {{ t(`priceAlerts.statuses.${trigger.status}`) }}
                </span>
              </span>
              <span class="monet-muted pa-row__meta">
                {{ triggerDetail(trigger) }}
                <template v-if="trigger.merchantName"> · {{ trigger.merchantName }}</template>
                <template v-if="trigger.occurredOn"> · {{ trigger.occurredOn }}</template>
              </span>
            </div>
            <div class="pa-row__actions">
              <RouterLink
                v-if="trigger.receiptId"
                :to="{ name: 'receipt', params: { id: trigger.receiptId } }"
                class="report-link"
              >
                {{ t('priceAlerts.viewReceipt') }}
              </RouterLink>
              <RouterLink v-if="trigger.status === 'OPEN'" :to="{ name: 'inbox' }" class="report-link">
                {{ t('nav.inbox') }}
              </RouterLink>
            </div>
          </li>
        </ul>
        <UiPagination
          v-if="triggers.totalPages > 1"
          :page="triggers.page"
          :pages="triggers.totalPages"
          :label="t('priceAlerts.triggersHeading')"
          @change="(p: number) => { page = p }"
        />
      </template>
    </section>

    <PriceAlertRuleDialog
      v-model="dialogOpen"
      :editing="editingRule"
      :products="products"
      :categories="props.categories"
      @saved="onSaved"
    />
  </section>
</template>

<style scoped>
.price-alerts { display: grid; gap: 1.25rem; min-width: 0; }
.price-alerts :is(h2, p, ul) { margin: 0; }
.pa-section { display: grid; gap: .7rem; min-width: 0; }
.pa-section h2 { display: inline-flex; align-items: center; gap: .45rem; }
.pa-hint { font-size: .88rem; }
.pa-filter { min-width: 11rem; }
.pa-list { list-style: none; padding: 0; border: 1px solid var(--monet-divider); background: var(--monet-surface); }
.pa-row { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: .5rem .85rem; padding: .6rem .85rem; }
.pa-row + .pa-row { border-block-start: 1px solid var(--monet-divider); }
.pa-row.paused { opacity: .68; }
.pa-row__main { display: grid; gap: .18rem; min-width: 0; }
.pa-row__title { display: flex; flex-wrap: wrap; align-items: center; gap: .45rem; }
.pa-row__meta { font-size: .84rem; }
.pa-row__actions { display: flex; align-items: center; gap: .45rem; flex-shrink: 0; }
.pa-badge { font-size: .74rem; padding: .1rem .4rem; border: 1px solid var(--monet-divider); background: var(--monet-selection); }
.pa-status--open { border-color: var(--monet-signal); color: var(--monet-accent); }
.report-link { color: var(--monet-accent); text-underline-offset: .2em; font-weight: 500; }
</style>
