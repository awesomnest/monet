<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { INCOME_SOURCE_KINDS, incomeSourcesPath, listIncomeSources, type IncomeSource, type IncomeSourceKind } from '@/api/incomeSources'
import type { Account } from '@/api/types'
import { errorText } from '@/utils/errors'
import UiDialog from './ui/UiDialog.vue'
import UiInput from './ui/UiInput.vue'
import UiSelect from './ui/UiSelect.vue'

const props = defineProps<{ account: Account }>()
const { t } = useI18n()
const open = ref(false)
const loading = ref(false)
const busy = ref(false)
const loadError = ref('')
const writeError = ref('')
const canManage = ref(false)
const items = ref<IncomeSource[]>([])
const editing = ref<IncomeSource | null>(null)
const label = ref('')
const kind = ref<IncomeSourceKind>('SALARY')
const kinds = computed(() => INCOME_SOURCE_KINDS.map((value) => ({ value, title: t(`incomeSources.kind.${value}`) })))

function select(item: IncomeSource | null) {
  editing.value = item
  label.value = item?.label ?? ''
  kind.value = item?.kind ?? 'SALARY'
  writeError.value = ''
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const result = await listIncomeSources(props.account.id)
    items.value = result.items
    canManage.value = result.canManage
    select(null)
  } catch (cause) {
    loadError.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}
watch(open, (visible) => { if (visible) void load() })

async function save(item = editing.value, change?: { archived: boolean }) {
  if (busy.value || !canManage.value || (!change && !label.value.trim())) return
  busy.value = true
  writeError.value = ''
  try {
    const path = incomeSourcesPath(props.account.id)
    const updated = item
      ? await api<IncomeSource>('PUT', `${path}/${item.id}`, { updatedAt: item.updatedAt, ...(change ?? { label: label.value.trim(), kind: kind.value }) })
      : await api<IncomeSource>('POST', path, { label: label.value.trim(), kind: kind.value })
    items.value = [...items.value.filter(({ id }) => id !== updated.id), updated]
      .sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || a.label.localeCompare(b.label))
    if (!change || editing.value?.id === updated.id) select(null)
  } catch (cause) {
    writeError.value = errorText(cause, t)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiDialog v-model="open" :title="t('incomeSources.title')" placement="editor" :busy="busy || loading">
    <template #trigger>
      <button type="button" class="monet-button">{{ t('incomeSources.title') }}</button>
    </template>
    <div class="monet-form">
      <p class="monet-muted">{{ account.name }}</p>
      <p v-if="loading" role="status">{{ t('common.loading') }}</p>
      <div v-else-if="loadError" class="monet-notice monet-notice--error">
        <p role="alert">{{ loadError }}</p>
        <button type="button" class="monet-button" @click="load">{{ t('common.reload') }}</button>
      </div>
      <template v-else>
        <ul v-if="items.length" class="source-list" role="list">
          <li v-for="item in items" :key="item.id">
            <div><strong>{{ item.label }}</strong><p class="monet-muted">{{ t(`incomeSources.kind.${item.kind}`) }}<span v-if="item.archivedAt"> · {{ t('accounts.archived') }}</span></p></div>
            <div v-if="canManage" class="monet-actions">
              <button type="button" class="monet-button" :disabled="busy" :aria-label="`${t('common.edit')} ${item.label}`" @click="select(item)">
                {{ t('common.edit') }}
              </button>
              <button type="button" class="monet-button" :disabled="busy"
                :aria-label="`${t(item.archivedAt ? 'accounts.unarchive' : 'accounts.archive')} ${item.label}`"
                @click="save(item, { archived: !item.archivedAt })">
                {{ t(item.archivedAt ? 'accounts.unarchive' : 'accounts.archive') }}
              </button>
            </div>
          </li>
        </ul>
        <p v-else class="monet-muted">{{ t('incomeSources.empty') }}</p>
        <form v-if="canManage" class="monet-form" @submit.prevent="save()">
          <h3>{{ t(editing ? 'incomeSources.edit' : 'incomeSources.add') }}</h3>
          <div class="monet-form__grid">
            <UiInput v-model="label" :label="t('incomeSources.label')" maxlength="100" required :disabled="busy" />
            <UiSelect v-model="kind" :label="t('incomeSources.type')" :items="kinds" :disabled="busy" />
          </div>
          <div v-if="writeError" class="monet-notice monet-notice--error">
            <p role="alert">{{ writeError }}</p>
            <button type="button" class="monet-button" @click="load">{{ t('common.reload') }}</button>
          </div>
          <footer class="monet-form__footer">
            <button v-if="editing" type="button" class="monet-button" :disabled="busy" @click="select(null)">{{ t('common.cancel') }}</button>
            <button type="submit" class="monet-button monet-button--primary" :disabled="busy || !label.trim()" :aria-busy="busy">{{ t('common.save') }}</button>
          </footer>
        </form>
      </template>
    </div>
  </UiDialog>
</template>

<style scoped>
.source-list { list-style: none; padding: 0; }
.source-list li { display: flex; flex-wrap: wrap; gap: .5rem; justify-content: space-between; align-items: center; padding-block: .5rem; border-block-end: 1px solid var(--monet-divider); }
</style>
