<script setup lang="ts">
import UiDataTable from '@/components/ui/UiDataTable.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { Plus, Pencil } from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { Brand } from '@/api/types'
import { errorText } from '@/utils/errors'

const { t } = useI18n()
const brands = ref<Brand[]>([])
const loading = ref(true)
const listError = ref('')
const editor = ref(false)
const editing = ref<Brand | null>(null)
const name = ref('')
const saving = ref(false)
const formError = ref('')
const headers = computed(() => [
  { key: 'name', title: t('catalogue.name') },
  { key: 'actions', title: '' },
])

async function load(): Promise<void> {
  loading.value = true
  listError.value = ''
  try {
    brands.value = await api<Brand[]>('GET', '/brands')
  } catch (e) {
    listError.value = errorText(e, t)
  } finally {
    loading.value = false
  }
}

function openEditor(brand: Brand | null = null): void {
  editing.value = brand
  name.value = brand?.name ?? ''
  formError.value = ''
  editor.value = true
}

async function save(): Promise<void> {
  if (!name.value.trim() || saving.value) return
  saving.value = true
  formError.value = ''
  try {
    const current = editing.value
    const body = { name: name.value.trim() }
    if (current) {
      await api('PUT', `/brands/${current.id}`, { ...body, updatedAt: current.updatedAt })
    } else {
      await api('POST', '/brands', body)
    }
    await load()
    editor.value = false
  } catch (e) {
    formError.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="monet-actions monet-end monet-after">
      <button @click="openEditor()" type="button" class="monet-button monet-button--primary">
        <Plus :size="18" aria-hidden="true" />
        {{ t('catalogue.addBrand') }}
      </button>
    </div>
    <div v-if="listError" class="monet-after monet-notice monet-notice--error" role="alert">
      {{ listError }}
      <button @click="load" type="button" class="monet-button monet-button--quiet">
        {{ t('common.reload') }}
      </button>
    </div>
    <UiDataTable
      :headers="headers"
      :items="brands"
      :loading="loading"
      :label="t('catalogue.brands')"
      :empty="t('common.empty')"
    >
      <template #actions="{ item }">
        <div class="monet-actions monet-end">
          <button
            :title="t('catalogue.editBrand')"
            :aria-label="t('catalogue.editBrandAction', { name: item.name })"
            @click="openEditor(item)"
            type="button"
            class="monet-icon-button monet-button--quiet"
            :disabled="loading"
          >
            <Pencil :size="18" aria-hidden="true" />
          </button>
        </div>
      </template>
    </UiDataTable>
    <UiDialog
      v-model="editor"
      :title="t(editing ? 'catalogue.editBrand' : 'catalogue.addBrand')"
      placement="editor"
      :busy="saving"
    >
      <form @submit.prevent="save" class="monet-form">
        <div class="monet-stack">
          <UiInput v-model="name" :label="t('catalogue.name')" maxlength="100" autofocus />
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
            :disabled="!name.trim() || saving"
          >
            {{ t('common.save') }}
          </button>
        </footer>
      </form>
    </UiDialog>
  </section>
</template>
