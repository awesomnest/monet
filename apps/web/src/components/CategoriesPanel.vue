<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { Plus, Pencil, Trash2 } from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { Category } from '@/api/types'
import { categoryName, categoryPaths } from '@/utils/categories'
import { errorText } from '@/utils/errors'

const { t, locale } = useI18n()
const categories = ref<Category[]>([])
const loading = ref(true)
const error = ref('')
const editor = ref(false)
const editing = ref<Category | null>(null)
const deleting = ref<Category | null>(null)
const saving = ref(false)
const formError = ref('')
const form = ref({ nameSk: '', nameEn: '', parentId: null as string | null })
const validNames = computed(() => Boolean(form.value.nameSk.trim() && form.value.nameEn.trim()))

const categoryRows = computed(() => categoryPaths(categories.value, locale.value)
  .sort((a, b) => a.title.localeCompare(b.title, locale.value)))

const parentItems = computed(() => {
  const paths = categoryPaths(categories.value, locale.value)
  const editingId = editing.value?.id
  const subtreeDepth = editingId
    ? Math.max(
        0,
        ...paths
          .filter((item) => item.ancestors.includes(editingId))
          .map((item) => item.ancestors.length - item.ancestors.indexOf(editingId)),
      )
    : 0
  return paths.filter(
    (item) =>
      item.value !== editingId &&
      !(editingId && item.ancestors.includes(editingId)) &&
      item.ancestors.length + subtreeDepth <= 1,
  )
})

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    categories.value = await api<Category[]>('GET', '/categories')
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    loading.value = false
  }
}

function openEditor(id?: string): void {
  const category = categories.value.find((item) => item.id === id) ?? null
  editing.value = category
  form.value = {
    nameSk: category?.nameSk ?? '',
    nameEn: category?.nameEn ?? '',
    parentId: category?.parentId ?? null,
  }
  formError.value = ''
  editor.value = true
}

function openDelete(id: string): void {
  deleting.value = categories.value.find((item) => item.id === id) ?? null
  formError.value = ''
}

async function mutate(action: () => Promise<unknown>, close: () => void): Promise<void> {
  if (saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await action()
    await load()
    close()
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

function save(): Promise<void> {
  if (!validNames.value) return Promise.resolve()
  const current = editing.value
  const body = { ...form.value, nameSk: form.value.nameSk.trim(), nameEn: form.value.nameEn.trim() }
  return mutate(
    () =>
      current
        ? api('PUT', `/categories/${current.id}`, { ...body, updatedAt: current.updatedAt })
        : api('POST', '/categories', body),
    () => {
      editor.value = false
    },
  )
}

function remove(): Promise<void> {
  const category = deleting.value
  if (!category) return Promise.resolve()
  return mutate(
    () => api('DELETE', `/categories/${category.id}`),
    () => {
      deleting.value = null
    },
  )
}

onMounted(load)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="monet-actions monet-end monet-after">
      <button
        @click="openEditor()"
        type="button"
        class="monet-button monet-button--primary"
        :disabled="loading"
      >
        <Plus :size="18" aria-hidden="true" />
        {{ t('categories.add') }}
      </button>
    </div>
    <progress v-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>
    <div v-else-if="error" class="monet-notice monet-notice--error" role="alert">
      {{ error }}
      <button @click="load" type="button" class="monet-button monet-button--quiet">
        {{ t('common.reload') }}
      </button>
    </div>
    <ul v-else-if="categoryRows.length" class="monet-list" role="list">
      <li v-for="item in categoryRows" :key="item.value">
        <div class="monet-actions monet-between">
          <span>{{ item.title }}</span>
          <div class="monet-actions">
            <button
              :aria-label="t('categories.editAction', { name: item.title })"
              @click.stop="openEditor(item.value)"
              type="button"
              class="monet-icon-button monet-button--quiet"
            >
              <Pencil :size="18" aria-hidden="true" />
            </button>
            <button
              :aria-label="t('categories.deleteAction', { name: item.title })"
              @click.stop="openDelete(item.value)"
              type="button"
              class="monet-icon-button monet-button--quiet"
            >
              <Trash2 :size="18" aria-hidden="true" />
            </button>
          </div>
        </div>
      </li>
    </ul>
    <p v-else class="monet-muted">{{ t('common.empty') }}</p>
    <UiDialog
      v-model="editor"
      :title="t(editing ? 'categories.edit' : 'categories.add')"
      placement="editor"
      :busy="saving"
    >
      <div class="monet-stack">
        <div class="monet-stack">
          <UiInput v-model="form.nameSk" :label="t('categories.nameSk')" maxlength="100" autofocus />
          <UiInput v-model="form.nameEn" :label="t('categories.nameEn')" maxlength="100" />
          <UiSelect
            v-model="form.parentId"
            :label="t('categories.parent')"
            :items="parentItems"
            :empty="t('categories.root')"
          />
          <div v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="editor = false" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <button
            @click="save"
            type="button"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="!validNames || saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </div>
    </UiDialog>
    <UiDialog
      :model-value="deleting !== null"
      @update:model-value="deleting = null"
      :title="t('common.delete')"
      placement="editor"
      :busy="saving"
    >
      <div v-if="deleting" class="monet-stack">
        <div class="monet-stack">
          {{ t('categories.deleteConfirm', { name: categoryName(deleting, locale) }) }}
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
