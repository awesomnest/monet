<script setup lang="ts">
import { Copy, History, MapPin, Plus, QrCode, ShoppingCart, Trash2 } from '@lucide/vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import {
  addShoppingListItem,
  cloneShoppingList,
  createShoppingList,
  deleteShoppingList,
  deleteShoppingListItem,
  endShoppingSession,
  listShoppingLists,
  optimizeShoppingListApi,
  seedShoppingListFromEvent,
  startShoppingSession,
  updateShoppingList,
  updateShoppingListItem,
  type ShoppingList,
  type ShoppingListItem,
  type ShoppingOptimizationResult,
} from '@/api/shopping'
import { PRODUCT_UNITS, type EventOption, type Product, type ProductUnit } from '@/api/types'
import LeafletsPanel from '@/components/LeafletsPanel.vue'
import ShoppingListOptimizerPanel from '@/components/ShoppingListOptimizerPanel.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/utils/errors'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const { t } = useI18n()

const isChild = computed(() => !auth.canUseMoney)
const activeTab = ref<'lists' | 'leaflets'>('lists')
const lists = ref<ShoppingList[]>([])
const selectedId = ref<string | null>(null)
const products = ref<Product[]>([])
const events = ref<EventOption[]>([])
const loading = ref(false)
const error = ref('')
const notice = ref('')

// Create/Edit list dialog
const listDialogOpen = ref(false)
const editingList = ref<ShoppingList | null>(null)
const listName = ref('')
const listEventId = ref<string | null>(null)
const listIsTemplate = ref(false)
const savingList = ref(false)
const listFormError = ref('')

// Add item form
const itemProductId = ref<string | null>(null)
const itemCustomName = ref('')
const itemQuantity = ref('1')
const itemUnit = ref<ProductUnit | null>(null)
const itemNote = ref('')
const addingItem = ref(false)

// Optimizer state (adult/admin only)
const optimization = ref<ShoppingOptimizationResult | null>(null)
const optimizing = ref(false)
const optimizerError = ref('')

const activeList = computed(() => lists.value.find((l) => l.id === selectedId.value) ?? null)

// Zero-permission "I'm at the shop": no location, only an explicit, time-limited opt-in per list.
const SHOP_SESSION_MINUTES = 90
const sessionBusy = ref(false)
const nowMs = ref(Date.now())
let clock: ReturnType<typeof setInterval> | undefined
const mySession = computed(() => {
  const session = activeList.value?.myActiveSession
  return session && Date.parse(session.expiresAt) > nowMs.value ? session : null
})
const minutesLeft = computed(() =>
  mySession.value ? Math.max(1, Math.ceil((Date.parse(mySession.value.expiresAt) - nowMs.value) / 60_000)) : 0,
)
const otherShoppers = computed(() =>
  (activeList.value?.activeShoppers ?? []).filter(
    (shopper) => shopper.userId !== auth.user?.id && Date.parse(shopper.expiresAt) > nowMs.value,
  ),
)

const unitOptions = computed(() =>
  PRODUCT_UNITS.map((u) => ({ value: u, title: t(`catalogue.units.${u}`) })),
)

const productOptions = computed(() =>
  products.value.map((p) => ({ value: p.id, title: p.name })),
)

const eventOptions = computed(() =>
  events.value.map((e) => ({ value: e.id, title: e.name })),
)

async function loadLists(preferId?: string): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const fetched = await listShoppingLists()
    lists.value = fetched
    const targetId =
      preferId ??
      (typeof route.query.listId === 'string' ? route.query.listId : null) ??
      selectedId.value
    if (targetId && fetched.some((l) => l.id === targetId)) {
      selectedId.value = targetId
    } else {
      selectedId.value = fetched[0]?.id ?? null
    }
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    loading.value = false
  }
}

async function loadOptions(): Promise<void> {
  if (isChild.value) return
  try {
    const [prods, evs] = await Promise.all([
      api<Product[]>('GET', '/products'),
      api<EventOption[]>('GET', '/events/options'),
    ])
    products.value = prods
    events.value = evs
  } catch {
    // Lists remain usable even if auxiliary pickers fail.
  }
}

async function refreshOptimizer(): Promise<void> {
  if (isChild.value || !selectedId.value) {
    optimization.value = null
    return
  }
  const currentId = selectedId.value
  optimizing.value = true
  optimizerError.value = ''
  try {
    const res = await optimizeShoppingListApi(currentId)
    if (selectedId.value === currentId) optimization.value = res
  } catch (e) {
    if (selectedId.value === currentId) optimizerError.value = errorText(e, t)
  } finally {
    if (selectedId.value === currentId) optimizing.value = false
  }
}

function openCreateList(list?: ShoppingList): void {
  editingList.value = list ?? null
  listName.value = list?.name ?? ''
  listEventId.value = list?.eventId ?? null
  listIsTemplate.value = list?.isTemplate ?? false
  listFormError.value = ''
  listDialogOpen.value = true
}

async function saveList(): Promise<void> {
  if (savingList.value || !listName.value.trim()) return
  savingList.value = true
  listFormError.value = ''
  try {
    const saved = editingList.value
      ? await updateShoppingList(editingList.value.id, {
          name: listName.value.trim(),
          eventId: listEventId.value,
          isTemplate: listIsTemplate.value,
        })
      : await createShoppingList({
          name: listName.value.trim(),
          eventId: listEventId.value,
          isTemplate: listIsTemplate.value,
        })
    listDialogOpen.value = false
    await loadLists(saved.id)
  } catch (e) {
    listFormError.value = errorText(e, t)
  } finally {
    savingList.value = false
  }
}

async function handleClone(): Promise<void> {
  if (!activeList.value) return
  error.value = ''
  notice.value = ''
  try {
    const cloned = await cloneShoppingList(activeList.value.id)
    notice.value = t('shopping.clonedNotice', { name: cloned.name })
    await loadLists(cloned.id)
  } catch (e) {
    error.value = errorText(e, t)
  }
}

async function handleSeedFromEvent(): Promise<void> {
  if (!activeList.value) return
  error.value = ''
  notice.value = ''
  try {
    const updated = await seedShoppingListFromEvent(activeList.value.id)
    lists.value = lists.value.map((l) => (l.id === updated.id ? updated : l))
    notice.value = t('shopping.seededFromEvent')
    await refreshOptimizer()
  } catch (e) {
    error.value = errorText(e, t)
  }
}

async function handleDeleteList(): Promise<void> {
  if (!activeList.value) return
  error.value = ''
  try {
    await deleteShoppingList(activeList.value.id)
    selectedId.value = null
    await loadLists()
  } catch (e) {
    error.value = errorText(e, t)
  }
}

async function handleAddItem(): Promise<void> {
  if (!activeList.value || addingItem.value) return
  if (!itemProductId.value && !itemCustomName.value.trim()) return
  addingItem.value = true
  error.value = ''
  notice.value = ''
  try {
    await addShoppingListItem(activeList.value.id, {
      productId: isChild.value ? null : itemProductId.value,
      customName: itemCustomName.value.trim() || null,
      quantity: itemQuantity.value.trim() || '1',
      unit: isChild.value ? null : itemUnit.value,
      note: itemNote.value.trim() || null,
    })
    itemProductId.value = null
    itemCustomName.value = ''
    itemQuantity.value = '1'
    itemUnit.value = null
    itemNote.value = ''
    if (isChild.value) notice.value = t('shopping.childRequestAdded')
    await loadLists(activeList.value.id)
    await refreshOptimizer()
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    addingItem.value = false
  }
}

async function toggleItemChecked(item: ShoppingListItem): Promise<void> {
  if (isChild.value || !activeList.value || item.status === 'PURCHASED') return
  const nextStatus = item.status === 'CHECKED' ? 'PENDING' : 'CHECKED'
  try {
    await updateShoppingListItem(activeList.value.id, item.id, { status: nextStatus })
    await loadLists(activeList.value.id)
  } catch (e) {
    error.value = errorText(e, t)
  }
}

async function removeItem(item: ShoppingListItem): Promise<void> {
  if (isChild.value || !activeList.value) return
  try {
    await deleteShoppingListItem(activeList.value.id, item.id)
    await loadLists(activeList.value.id)
    await refreshOptimizer()
  } catch (e) {
    error.value = errorText(e, t)
  }
}

async function startShopping(): Promise<void> {
  if (!activeList.value || sessionBusy.value) return
  const listId = activeList.value.id
  sessionBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    await startShoppingSession(listId, SHOP_SESSION_MINUTES)
    await loadLists(listId)
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    sessionBusy.value = false
  }
}

async function stopShopping(): Promise<void> {
  if (!activeList.value || sessionBusy.value) return
  const listId = activeList.value.id
  sessionBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    await endShoppingSession(listId)
    await loadLists(listId)
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    sessionBusy.value = false
  }
}

function goScanReceipt(): void {
  if (!activeList.value) return
  void router.push({ name: 'upload', query: { shoppingListId: activeList.value.id } })
}

watch(selectedId, () => {
  void refreshOptimizer()
})

onMounted(() => {
  void loadLists()
  void loadOptions()
  clock = setInterval(() => { nowMs.value = Date.now() }, 30_000)
})

onUnmounted(() => clearInterval(clock))
</script>

<template>
  <section class="monet-workspace monet-stack">
    <header class="monet-actions monet-between">
      <h1 class="shopping-title">
        <ShoppingCart :size="22" aria-hidden="true" />
        {{ t('nav.shopping') }}
      </h1>
      <button
        v-if="!isChild && activeTab === 'lists'"
        type="button"
        class="monet-button monet-button--primary"
        @click="openCreateList()"
      >
        <Plus :size="18" aria-hidden="true" />
        {{ t('shopping.newList') }}
      </button>
    </header>

    <div v-if="!isChild" class="list-tabs" role="tablist" :aria-label="t('nav.shopping')">
      <button
        type="button"
        role="tab"
        class="monet-button"
        :class="{ 'monet-button--primary': activeTab === 'lists' }"
        :aria-selected="activeTab === 'lists'"
        @click="activeTab = 'lists'"
      >
        {{ t('shopping.tabLists') }}
      </button>
      <button
        type="button"
        role="tab"
        class="monet-button"
        :class="{ 'monet-button--primary': activeTab === 'leaflets' }"
        :aria-selected="activeTab === 'leaflets'"
        @click="activeTab = 'leaflets'"
      >
        {{ t('shopping.tabLeaflets') }}
      </button>
    </div>

    <LeafletsPanel v-if="!isChild && activeTab === 'leaflets'" :products="products" @changed="refreshOptimizer" />

    <template v-else>
      <p v-if="isChild" class="monet-muted">{{ t('shopping.childHint') }}</p>
      <div v-if="notice" class="monet-notice monet-notice--success" role="status">{{ notice }}</div>
      <div v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</div>
      <progress v-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>

      <template v-else-if="lists.length">
      <div class="list-tabs" role="tablist" :aria-label="t('nav.shopping')">
        <button
          v-for="l in lists"
          :key="l.id"
          type="button"
          role="tab"
          class="monet-button"
          :class="{ 'monet-button--primary': l.id === selectedId }"
          :aria-selected="l.id === selectedId"
          @click="selectedId = l.id"
        >
          {{ l.name }} ({{ l.pendingCount + l.checkedCount }})
        </button>
      </div>

      <template v-if="activeList">
        <div class="monet-panel monet-stack">
          <div class="monet-toolbar">
            <div class="monet-actions">
              <h2>{{ activeList.name }}</h2>
              <span v-if="activeList.eventName" class="monet-status">{{ activeList.eventName }}</span>
              <span v-if="activeList.isTemplate" class="monet-status">{{ t('shopping.templateBadge') }}</span>
            </div>
            <div v-if="!isChild" class="monet-actions">
              <button
                v-if="activeList.eventId"
                type="button"
                class="monet-button"
                @click="handleSeedFromEvent"
              >
                <History :size="16" aria-hidden="true" />
                {{ t('shopping.importEventHistory') }}
              </button>
              <button type="button" class="monet-button" @click="goScanReceipt">
                <QrCode :size="16" aria-hidden="true" />
                {{ t('shopping.scanReceipt') }}
              </button>
              <button type="button" class="monet-button" @click="handleClone">
                <Copy :size="16" aria-hidden="true" />
                {{ t('shopping.cloneList') }}
              </button>
              <button type="button" class="monet-button" @click="openCreateList(activeList)">
                {{ t('common.edit') }}
              </button>
              <button
                type="button"
                class="monet-icon-button monet-button--quiet"
                :aria-label="t('common.delete')"
                @click="handleDeleteList"
              >
                <Trash2 :size="18" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div v-if="activeList.status === 'ACTIVE'" class="at-shop monet-stack" data-test="at-shop">
            <div v-if="mySession" class="monet-notice monet-notice--success at-shop__bar" role="status">
              <span class="at-shop__text">
                <MapPin :size="16" aria-hidden="true" />
                {{ t('shopping.atShopActive', { minutes: minutesLeft }, minutesLeft) }}
              </span>
              <span class="monet-actions">
                <button type="button" class="monet-button" :disabled="sessionBusy" :aria-busy="sessionBusy"
                  data-test="at-shop-extend" @click="startShopping">
                  {{ t('shopping.atShopExtend', { minutes: SHOP_SESSION_MINUTES }) }}
                </button>
                <button type="button" class="monet-button monet-button--primary" :disabled="sessionBusy"
                  data-test="at-shop-end" @click="stopShopping">
                  {{ t('shopping.atShopEnd') }}
                </button>
              </span>
            </div>
            <div v-else class="at-shop__bar">
              <button type="button" class="monet-button" :disabled="sessionBusy" :aria-busy="sessionBusy"
                data-test="at-shop-start" @click="startShopping">
                <MapPin :size="16" aria-hidden="true" />
                {{ t('shopping.atShopStart') }}
              </button>
              <span class="monet-muted at-shop__hint">{{ t('shopping.atShopHint', { minutes: SHOP_SESSION_MINUTES }) }}</span>
            </div>
            <p v-if="otherShoppers.length" class="monet-muted" data-test="at-shop-others">
              {{ t('shopping.atShopOthers', { names: otherShoppers.map((s) => s.name).join(', ') }) }}
            </p>
          </div>

          <form class="add-item-form" @submit.prevent="handleAddItem">
            <UiPicker
              v-if="!isChild"
              v-model="itemProductId"
              :label="t('catalogue.product')"
              :items="productOptions"
              clearable
            />
            <UiInput
              v-model="itemCustomName"
              :label="isChild ? t('shopping.childRequestLabel') : t('shopping.customItemName')"
              maxlength="200"
            />
            <UiInput
              v-model="itemQuantity"
              :label="t('shopping.quantity')"
              inputmode="decimal"
            />
            <UiSelect
              v-if="!isChild"
              v-model="itemUnit"
              :label="t('shopping.unit')"
              :items="unitOptions"
              :empty="t('common.none')"
            />
            <button
              type="submit"
              class="monet-button monet-button--primary add-item-submit"
              :disabled="addingItem || (!itemProductId && !itemCustomName.trim())"
              :aria-busy="addingItem"
            >
              <Plus :size="16" aria-hidden="true" />
              {{ isChild ? t('shopping.requestItem') : t('shopping.addItem') }}
            </button>
          </form>

          <ul v-if="activeList.items.length" class="monet-list" role="list">
            <li
              v-for="item in activeList.items"
              :key="item.id"
              class="monet-toolbar shopping-item-row"
              :class="{ 'shopping-item-row--done': item.status !== 'PENDING' }"
            >
              <label class="shopping-item-main">
                <input
                  v-if="!isChild"
                  type="checkbox"
                  :checked="item.status !== 'PENDING'"
                  :disabled="item.status === 'PURCHASED'"
                  @change="toggleItemChecked(item)"
                />
                <span>
                  <strong>{{ item.label }}</strong>
                  <span class="monet-muted">
                    · {{ item.quantity }}
                    <template v-if="item.unit">{{ t(`catalogue.units.${item.unit}`) }}</template>
                  </span>
                  <span v-if="item.status === 'PURCHASED'" class="monet-status item-pill">
                    {{ t('shopping.statusPurchased') }}
                  </span>
                  <span v-if="item.requestedByName" class="monet-status item-pill">
                    {{ t('shopping.requestedBy', { name: item.requestedByName }) }}
                  </span>
                </span>
              </label>
              <button
                v-if="!isChild"
                type="button"
                class="monet-icon-button monet-button--quiet"
                :aria-label="t('common.delete')"
                @click="removeItem(item)"
              >
                <Trash2 :size="16" aria-hidden="true" />
              </button>
            </li>
          </ul>
          <p v-else class="monet-muted">{{ t('shopping.emptyItems') }}</p>
        </div>

        <ShoppingListOptimizerPanel
          v-if="!isChild"
          :result="optimization"
          :loading="optimizing"
          :error="optimizerError"
          @refresh="refreshOptimizer"
        />
      </template>
    </template>

      <p v-else-if="!error" class="monet-muted">{{ t('shopping.emptyLists') }}</p>
    </template>

    <UiDialog
      v-if="!isChild"
      v-model="listDialogOpen"
      :title="t(editingList ? 'shopping.editList' : 'shopping.newList')"
      placement="editor"
      :busy="savingList"
    >
      <form class="monet-form" @submit.prevent="saveList">
        <UiInput v-model="listName" :label="t('shopping.listName')" maxlength="120" autofocus />
        <UiPicker
          v-model="listEventId"
          :label="t('events.assignment')"
          :items="eventOptions"
          clearable
        />
        <label class="monet-actions">
          <input v-model="listIsTemplate" type="checkbox" />
          <span>{{ t('shopping.isTemplate') }}</span>
        </label>
        <p v-if="listFormError" class="monet-notice monet-notice--error" role="alert">{{ listFormError }}</p>
        <footer class="monet-form__footer">
          <button type="button" class="monet-button" :disabled="savingList" @click="listDialogOpen = false">
            {{ t('common.cancel') }}
          </button>
          <button
            type="submit"
            class="monet-button monet-button--primary"
            :disabled="savingList || !listName.trim()"
            :aria-busy="savingList"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </form>
    </UiDialog>
  </section>
</template>

<style scoped>
.shopping-title { display: inline-flex; align-items: center; gap: 0.45rem; }
.list-tabs { display: flex; flex-wrap: wrap; gap: 0.45rem; }
.add-item-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: 0.65rem; align-items: end; }
.add-item-submit { justify-self: start; }
.shopping-item-row { padding-block: 0.45rem; border-bottom: 1px solid var(--monet-border, #e5e7eb); }
.shopping-item-row--done strong { text-decoration: line-through; opacity: 0.72; }
.shopping-item-main { display: inline-flex; align-items: center; gap: 0.55rem; }
.item-pill { margin-inline-start: 0.4rem; }
.at-shop { gap: 0.35rem; }
.at-shop__bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem; }
.at-shop__text { display: inline-flex; align-items: center; gap: 0.4rem; }
.at-shop__hint { flex: 1 1 14rem; font-size: 0.8125rem; }
</style>
