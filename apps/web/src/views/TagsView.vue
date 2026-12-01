<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { Plus, Pencil, Trash2 } from '@lucide/vue'
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { Tag } from '@/api/types'
import { errorText } from '@/utils/errors'

const { t } = useI18n()
const tags = ref<Tag[]>([])
const error = ref('')
const loading = ref(false)
const saving = ref(false)
const formError = ref('')
const editorOpen = ref(false)
const editing = ref<Tag | null>(null)
const deleting = ref<Tag | null>(null)
const name = ref('')

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    tags.value = await api<Tag[]>('GET', '/tags')
  } catch (cause) {
    error.value = errorText(cause, t)
  } finally {
    loading.value = false
  }
}

function openEditor(tag?: Tag): void {
  editing.value = tag ?? null
  name.value = tag?.name ?? ''
  formError.value = ''
  editorOpen.value = true
}

async function save(): Promise<void> {
  if (saving.value || !name.value.trim()) return
  saving.value = true
  formError.value = ''
  try {
    const tag = editing.value
    if (tag)
      await api('PUT', `/tags/${tag.id}`, { name: name.value.trim(), updatedAt: tag.updatedAt })
    else await api('POST', '/tags', { name: name.value.trim() })
    editorOpen.value = false
    await load()
  } catch (cause) {
    formError.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

function confirmRemoval(tag: Tag): void {
  formError.value = ''
  deleting.value = tag
}

async function remove(): Promise<void> {
  if (!deleting.value || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    await api('DELETE', `/tags/${deleting.value.id}`)
    deleting.value = null
    await load()
  } catch (cause) {
    formError.value = errorText(cause, t)
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="monet-actions monet-between monet-after">
      <h1>{{ t('nav.tags') }}</h1>
      <button
        @click="openEditor()"
        type="button"
        class="monet-button monet-button--primary"
        :disabled="loading"
      >
        <Plus :size="18" aria-hidden="true" />
        {{ t('tags.add') }}
      </button>
    </div>
    <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">{{ error }}</div>
    <progress v-if="loading" class="monet-progress" :aria-label="t('common.loading')"></progress>
    <ul v-else-if="tags.length" class="monet-list" role="list">
      <li v-for="tag in tags" :key="tag.id">
        <strong>{{ tag.name }}</strong>
        <button
          :aria-label="t('tags.rename')"
          @click="openEditor(tag)"
          type="button"
          class="monet-icon-button monet-button--quiet"
        >
          <Pencil :size="18" aria-hidden="true" />
        </button>
        <button
          :aria-label="t('common.delete')"
          @click="confirmRemoval(tag)"
          type="button"
          class="monet-icon-button monet-button--quiet"
        >
          <Trash2 :size="18" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <p v-else-if="!error">{{ t('common.empty') }}</p>
    <UiDialog
      v-model="editorOpen"
      :title="t(editing ? 'tags.rename' : 'tags.add')"
      placement="editor"
      :busy="saving"
    >
      <div class="monet-stack">
        <form @submit.prevent="save" class="monet-form">
          <div class="monet-stack">
            <UiInput v-model="name" :label="t('tags.name')" maxlength="100" autofocus />
            <div v-if="formError" class="monet-notice monet-notice--error" role="alert">{{ formError }}</div>
          </div>
          <footer class="monet-form__footer">
            <div class="monet-spacer" aria-hidden="true"></div>
            <button @click="editorOpen = false" type="button" class="monet-button" :disabled="saving">
              {{ t('common.cancel') }}
            </button>
            <button
              type="submit"
              class="monet-button monet-button--primary"
              :aria-busy="saving"
              :disabled="!name.trim() || saving"
            >
              {{ t('common.save') }}
            </button>
          </footer>
        </form>
      </div>
    </UiDialog>
    <UiDialog
      :model-value="deleting !== null"
      @update:model-value="deleting = null"
      :title="t('common.delete')"
      placement="editor"
      :busy="saving"
    >
      <div class="monet-stack">
        <div class="monet-stack">
          <p>{{ t('tags.deleteConfirm', { name: deleting?.name }) }}</p>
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
