<script setup lang="ts">
import UiInput from '@/components/ui/UiInput.vue'
import UiPicker from '@/components/ui/UiPicker.vue'
import UiDataTable from '@/components/ui/UiDataTable.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import type { AuditLogEntry, ManagedUser, Page } from '@/api/types'
import { errorText } from '@/utils/errors'

const { t, locale } = useI18n()
const filters = reactive({ entityType: '', actorId: null as string | null, from: '', to: '' })
const page = ref(1)
const pageSize = 25
const total = ref(0)
const entries = ref<AuditLogEntry[]>([])
const actors = ref<ManagedUser[]>([])
const loading = ref(false)
const listError = ref('')
const actorError = ref('')
const selected = ref<AuditLogEntry | null>(null)
const snapshots = ['before', 'after'] as const
let appliedFilters = new URLSearchParams()
let latestRequest = 0

const invalidRange = computed(() => Boolean(filters.from && filters.to && filters.from > filters.to))
const actorNames = computed(() => new Map(actors.value.map(({ id, email }) => [id, email])))
const dateFormat = computed(() => new Intl.DateTimeFormat(locale.value, {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'UTC',
}))
const headers = computed(() => ['createdAt', 'actor', 'entity', 'action', 'changes'].map((key) => ({
  key,
  title: t(`audit.${key}`),
})))

async function load(nextPage: number): Promise<void> {
  const request = ++latestRequest
  const query = new URLSearchParams(appliedFilters)
  query.set('page', String(nextPage))
  query.set('pageSize', String(pageSize))
  loading.value = true
  listError.value = ''
  try {
    const result = await api<Page<AuditLogEntry>>('GET', `/audit-logs?${query}`)
    if (request !== latestRequest) return
    entries.value = result.items
    total.value = result.total
    page.value = result.page
  } catch (error) {
    if (request === latestRequest) listError.value = errorText(error, t)
  } finally {
    if (request === latestRequest) loading.value = false
  }
}

function applyFilters(): void {
  if (invalidRange.value || loading.value) return
  appliedFilters = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value?.trim()) appliedFilters.set(key, value.trim())
  }
  void load(1)
}

async function loadActors(): Promise<void> {
  try {
    actors.value = await api<ManagedUser[]>('GET', '/users')
  } catch {
    actorError.value = t('audit.actorsUnavailable')
  }
}

onMounted(() => {
  void load(1)
  void loadActors()
})
</script>

<template>
  <section class="monet-workspace monet-stack">
    <form @submit.prevent="applyFilters" class="monet-form">
      <div class="monet-form__grid">
        <div class="monet-grid-cell">
          <UiInput v-model="filters.entityType" :label="t('audit.entityType')" maxlength="50" type="search" />
        </div>
        <div class="monet-grid-cell">
          <UiPicker
            v-model="filters.actorId"
            :label="t('audit.actor')"
            :items="actors.map((option) => ({ value: option.id, title: option.email }))"
            clearable
          />
          <p v-if="actorError" class="monet-notice monet-notice--error" role="alert">{{ actorError }}</p>
        </div>
        <div class="monet-grid-cell">
          <UiInput v-model="filters.from" :label="t('audit.from')" type="date" />
        </div>
        <div class="monet-grid-cell"><UiInput v-model="filters.to" :label="t('audit.to')" type="date" /></div>
        <div class="monet-grid-cell">
          <button type="submit" class="monet-button" :disabled="invalidRange || loading">
            {{ t('audit.applyFilters') }}
          </button>
        </div>
      </div>
    </form>
    <div v-if="invalidRange" class="monet-before monet-notice monet-notice--warning" role="status">
      {{ t('audit.invalidRange') }}
    </div>
    <div v-if="listError" class="monet-before monet-notice monet-notice--error" role="alert">
      {{ listError }}
    </div>
    <UiDataTable
      :headers="headers"
      :items="entries"
      :page="page"
      :loading="loading"
      @update:page="load"
      class="monet-before"
      :label="t('settings.auditLog')"
      :empty="t('common.empty')"
      :total="total"
      :page-size="pageSize"
    >
      <template #createdAt="{ item }">
        <time :datetime="item.createdAt">{{ dateFormat.format(new Date(item.createdAt)) }}</time>
      </template>
      <template #actor="{ item }">
        {{ item.actorId ? (actorNames.get(item.actorId) ?? item.actorId) : t('audit.noActor') }}
      </template>
      <template #entity="{ item }">
        <div>{{ item.entityType }}</div>
        <div v-if="item.entityId" class="monet-small monet-muted">{{ item.entityId }}</div>
      </template>
      <template #changes="{ item }">
        <button
          v-if="item.before !== null || item.after !== null"
          @click="selected = item"
          type="button"
          class="monet-button monet-button--quiet"
        >
          {{ t('audit.viewChanges') }}
        </button>
        <span v-else>{{ t('common.none') }}</span>
      </template>
    </UiDataTable>
    <UiDialog
      :model-value="selected !== null"
      @update:model-value="selected = null"
      :title="t('audit.changes')"
      placement="editor"
      wide
    >
      <div v-if="selected" class="monet-stack">
        <p class="monet-muted">{{ selected.action }}</p>
        <div class="monet-stack">
          <div class="monet-form__grid">
            <div v-for="snapshot in snapshots" :key="snapshot" class="monet-grid-cell">
              <h2 class="monet-after">{{ t(`audit.${snapshot}`) }}</h2>
              <pre v-if="selected[snapshot] !== null" class="snapshot monet-pad">{{
                JSON.stringify(selected[snapshot], null, 2)
              }}</pre>
              <span v-else>{{ t('common.none') }}</span>
            </div>
          </div>
        </div>
        <footer class="monet-form__footer">
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="selected = null" type="button" class="monet-button">{{ t('common.close') }}</button>
        </footer>
      </div>
    </UiDialog>
  </section>
</template>

<style scoped>
.snapshot {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
