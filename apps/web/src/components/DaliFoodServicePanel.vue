<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ApiError } from '@/api/client'
import {
  issueFoodPrincipal, listFoodCategories, listFoodPrincipals, revokeFoodPrincipal,
  rotateFoodPrincipal, setFoodCategoryApproval, type FoodCategory, type FoodPrincipal,
} from '@/api/daliFoodService'
import UiDialog from '@/components/ui/UiDialog.vue'
import { errorText } from '@/utils/errors'

type Action = { kind: 'issue' }
  | { kind: 'rotate' | 'revoke'; principal: FoodPrincipal }
  | { kind: 'approve' | 'withdraw'; category: FoodCategory; label: string }
const confirmations = {
  rotate: 'confirmRotate', revoke: 'confirmRevoke', approve: 'confirmApprove', withdraw: 'confirmWithdraw',
} as const

const { t, locale } = useI18n()
const principals = ref<FoodPrincipal[]>([])
const categories = ref<FoodCategory[]>([])
const loadState = ref<'loading' | 'disabled' | 'error' | 'ready'>('loading')
const action = ref<Action | null>(null)
const busy = ref(false)
const actionError = ref('')
const name = ref('')
const status = ref('')
const token = ref('')
const tokenInput = ref<HTMLInputElement | null>(null)
const nameInput = ref<HTMLInputElement | null>(null)
const cancelButton = ref<HTMLButtonElement | null>(null)
const copyResult = ref<'copied' | 'copyFailed' | null>(null)
// Closing or leaving invalidates work already awaiting a credential response.
let dialogRevision = 0
let mounted = false

const dialogOpen = computed({
  get: () => action.value !== null,
  set: (open) => { if (!open) closeDialog() },
})
const categoryRows = computed(() => {
  const all = new Map(categories.value.map((category) => [category.id, category]))
  const label = (category: FoodCategory) => locale.value.toLowerCase().startsWith('sk') ? category.nameSk : category.nameEn
  return categories.value.map((category) => {
    const path = [label(category)]
    const visited = new Set([category.id])
    let parent = category.parentId ? all.get(category.parentId) : undefined
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id)
      path.unshift(label(parent))
      parent = parent.parentId ? all.get(parent.parentId) : undefined
    }
    return { ...category, label: path.join(' / ') }
  }).sort((a, b) => a.label.localeCompare(b.label, locale.value))
})

function formatDate(value: string) {
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

async function load(): Promise<void> {
  loadState.value = 'loading'
  try {
    const [credentialList, categoryList] = await Promise.all([listFoodPrincipals(), listFoodCategories()])
    if (!mounted) return
    principals.value = credentialList
    categories.value = categoryList
    loadState.value = 'ready'
  } catch (error) {
    if (!mounted) return
    loadState.value = error instanceof ApiError && error.status === 404 ? 'disabled' : 'error'
  }
}

function closeDialog(): void {
  dialogRevision++
  action.value = null
  busy.value = false
  name.value = ''
  token.value = ''
  // Clear the visible field synchronously, including when a page goes into the back/forward cache.
  if (tokenInput.value) tokenInput.value.value = ''
  copyResult.value = null
  actionError.value = ''
}

async function begin(selection: Action): Promise<void> {
  status.value = ''
  action.value = selection
  await nextTick()
  if (selection.kind === 'issue') nameInput.value?.focus()
  else cancelButton.value?.focus()
}

async function submit(): Promise<void> {
  const selection = action.value
  if (!selection || busy.value || token.value) return
  const requestedName = name.value.trim()
  if (selection.kind === 'issue' && !requestedName) return

  const revision = dialogRevision
  const isCurrent = () => mounted && revision === dialogRevision
  busy.value = true
  actionError.value = ''
  try {
    switch (selection.kind) {
      case 'issue':
      case 'rotate': {
        const { token: secret, ...metadata } = selection.kind === 'issue'
          ? await issueFoodPrincipal(requestedName)
          : await rotateFoodPrincipal(selection.principal.id)
        if (!isCurrent()) return
        const known = principals.value.some(({ id }) => id === metadata.id)
        principals.value = known
          ? principals.value.map((principal) => principal.id === metadata.id ? metadata : principal)
          : [metadata, ...principals.value]
        token.value = secret
        await nextTick()
        if (isCurrent()) tokenInput.value?.focus()
        break
      }
      case 'revoke':
        await revokeFoodPrincipal(selection.principal.id)
        if (!isCurrent()) return
        status.value = 'credentialRevoked'
        closeDialog()
        await load()
        break
      case 'approve':
      case 'withdraw': {
        const approved = selection.kind === 'approve'
        await setFoodCategoryApproval(selection.category.id, approved)
        if (!isCurrent()) return
        categories.value = categories.value.map((category) => category.id === selection.category.id ? { ...category, approved } : category)
        status.value = approved ? 'categoryApproved' : 'categoryWithdrawn'
        closeDialog()
        break
      }
    }
  } catch (error) {
    if (isCurrent()) actionError.value = errorText(error, t)
  } finally {
    if (isCurrent()) busy.value = false
  }
}

async function copyToken(): Promise<void> {
  if (!token.value) return
  const revision = dialogRevision
  try {
    await navigator.clipboard.writeText(token.value)
    if (revision === dialogRevision) copyResult.value = 'copied'
  } catch {
    if (revision !== dialogRevision) return
    tokenInput.value?.focus()
    tokenInput.value?.select()
    copyResult.value = 'copyFailed'
  }
}

function onPageShow(event: PageTransitionEvent): void {
  if (event.persisted) void load()
}

onMounted(() => {
  mounted = true
  window.addEventListener('pagehide', closeDialog)
  window.addEventListener('pageshow', onPageShow)
  void load()
})
onBeforeUnmount(() => {
  mounted = false
  closeDialog()
  window.removeEventListener('pagehide', closeDialog)
  window.removeEventListener('pageshow', onPageShow)
})
</script>

<template>
  <section class="monet-workspace monet-stack" aria-labelledby="dali-heading">
    <h2 id="dali-heading">{{ t('dali.title') }}</h2>
    <p v-if="loadState === 'loading'" role="status">{{ t('common.loading') }}</p>
    <p v-else-if="loadState === 'disabled'" role="status">{{ t('dali.disabled') }}</p>
    <div v-else-if="loadState === 'error'" class="monet-stack">
      <p class="monet-notice monet-notice--error" role="alert">{{ t('dali.loadFailed') }}</p>
      <button type="button" class="monet-button" @click="load">{{ t('settings.refresh') }}</button>
    </div>
    <template v-else>
      <p class="monet-muted">{{ t('dali.description') }}</p>
      <p v-if="status" class="monet-notice" role="status">{{ t(`dali.${status}`) }}</p>
      <section class="monet-stack" aria-labelledby="dali-credentials">
        <h3 id="dali-credentials">{{ t('dali.credentials') }}</h3>
        <p class="monet-muted">{{ t('dali.credentialsDescription') }}</p>
        <div>
          <button type="button" class="monet-button monet-button--primary" @click="begin({ kind: 'issue' })">
            {{ t('dali.issue') }}
          </button>
        </div>
        <p v-if="!principals.length" class="monet-muted">{{ t('dali.noCredentials') }}</p>
        <ul v-else class="monet-list" role="list" aria-labelledby="dali-credentials">
          <li v-for="principal in principals" :key="principal.id" class="dali-row">
            <div>
              <strong>{{ principal.name }}</strong>
              <p>{{ t(principal.revokedAt ? 'dali.revoked' : 'dali.active') }}</p>
              <p class="monet-muted">{{ t('dali.scope', { scope: principal.scope }) }}</p>
              <p class="monet-muted">{{ t('dali.createdAt', { date: formatDate(principal.createdAt) }) }}</p>
              <p class="monet-muted">
                {{ principal.rotatedAt ? t('dali.rotatedAt', { date: formatDate(principal.rotatedAt) }) : t('dali.neverRotated') }}
              </p>
              <p v-if="principal.revokedAt" class="monet-muted">{{ t('dali.revokedAt', { date: formatDate(principal.revokedAt) }) }}</p>
            </div>
            <div v-if="!principal.revokedAt" class="dali-actions">
              <button
                type="button" class="monet-button"
                :aria-label="t('dali.actionFor', { action: t('dali.rotate'), name: principal.name })"
                @click="begin({ kind: 'rotate', principal })"
              >{{ t('dali.rotate') }}</button>
              <button
                type="button" class="monet-button monet-button--danger"
                :aria-label="t('dali.actionFor', { action: t('dali.revoke'), name: principal.name })"
                @click="begin({ kind: 'revoke', principal })"
              >{{ t('dali.revoke') }}</button>
            </div>
          </li>
        </ul>
      </section>
      <section class="monet-stack" aria-labelledby="dali-categories">
        <h3 id="dali-categories">{{ t('dali.categories') }}</h3>
        <p class="monet-muted">{{ t('dali.categoriesDescription') }}</p>
        <p v-if="!categoryRows.length" class="monet-muted">{{ t('dali.noCategories') }}</p>
        <ul v-else class="monet-list" role="list" aria-labelledby="dali-categories">
          <li v-for="category in categoryRows" :key="category.id" class="dali-row">
            <div>
              <strong>{{ category.label }}</strong>
              <p>{{ t(category.approved ? 'dali.approved' : 'dali.unapproved') }}</p>
            </div>
            <button
              type="button"
              class="monet-button"
              :aria-label="t('dali.actionFor', { action: t(category.approved ? 'dali.withdraw' : 'dali.approve'), name: category.label })"
              @click="begin({ kind: category.approved ? 'withdraw' : 'approve', category, label: category.label })"
            >
              {{ t(category.approved ? 'dali.withdraw' : 'dali.approve') }}
            </button>
          </li>
        </ul>
      </section>
    </template>
    <UiDialog v-model="dialogOpen" :title="token ? t('dali.tokenTitle') : t(`dali.${action?.kind ?? 'issue'}`)" placement="editor" :busy="busy">
      <div v-if="token" class="monet-stack">
        <p id="dali-token-description">{{ t('dali.tokenDescription') }}</p>
        <label class="monet-control">
          <span class="monet-control__label">{{ t('dali.tokenLabel') }}</span>
          <input
            ref="tokenInput" class="monet-control__input dali-token" :value="token" readonly
            autocomplete="off" spellcheck="false" aria-describedby="dali-token-description"
          />
        </label>
        <p v-if="copyResult" role="status">{{ t(`dali.${copyResult}`) }}</p>
        <div class="dali-actions">
          <button type="button" class="monet-button monet-button--primary" @click="copyToken">{{ t('dali.copyToken') }}</button>
          <button type="button" class="monet-button" @click="closeDialog">{{ t('common.close') }}</button>
        </div>
      </div>
      <form v-else-if="action" class="monet-stack" @submit.prevent="submit">
        <label v-if="action.kind === 'issue'" class="monet-control">
          <span class="monet-control__label">{{ t('dali.credentialName') }}</span>
          <input ref="nameInput" v-model="name" class="monet-control__input" required maxlength="120" autocomplete="off" :disabled="busy" />
        </label>
        <p v-else>{{ t(`dali.${confirmations[action.kind]}`, { name: 'principal' in action ? action.principal.name : action.label }) }}</p>
        <p v-if="actionError" class="monet-notice monet-notice--error" role="alert">{{ actionError }}</p>
        <div class="dali-actions">
          <button
            type="submit"
            class="monet-button"
            :class="action.kind === 'revoke' || action.kind === 'withdraw' ? 'monet-button--danger' : 'monet-button--primary'"
            :disabled="busy || (action.kind === 'issue' && !name.trim())"
          >
            {{ t(busy ? 'common.loading' : `dali.${action.kind}`) }}
          </button>
          <button ref="cancelButton" type="button" class="monet-button" :disabled="busy" @click="closeDialog">{{ t('common.cancel') }}</button>
        </div>
      </form>
    </UiDialog>
  </section>
</template>

<style scoped>
.dali-row,
.dali-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.dali-row {
  justify-content: space-between;
}

.dali-token {
  width: 100%;
  min-width: 0;
  font-family: monospace;
}
</style>
