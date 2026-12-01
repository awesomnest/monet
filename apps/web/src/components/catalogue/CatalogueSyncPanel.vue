<script setup lang="ts">
import UiDialog from '@/components/ui/UiDialog.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import { errorText } from '@/utils/errors'

type Entry = Record<string, unknown>
type Action = 'KEEP_MINE' | 'USE_THEIRS' | 'SKIP'
type Change = {
  key: string
  name: string
  kind: string
  action: string
  change: string
  reason?: string
  local?: Entry
  remote: Entry
  base?: Entry
  candidates?: { id: string; name: string }[]
  effectiveChange?: { previous: string; next: string }
}
type Pull = { previewId: string; commit: string; counts: Record<string, number>; changes: Change[]; reviewed: boolean }
type Share = { previewId: string; commit: string | null; canOpenPr: boolean; document: Entry; changes: { key: string; name: string; kind: string }[] }

const { t } = useI18n()
const status = ref<{ runtime: boolean; canOpenPr: boolean } | null>(null)
const pull = ref<Pull | null>(null)
const initial = ref<Change[]>([])
const share = ref<Share | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const saving = ref(false)
const error = ref('')
const notice = ref('')
const pr = ref<string | null>(null)
const defaultChoice = ref<Action>('KEEP_MINE')
const choices = ref<Record<string, string | null>>({})
const showUnchanged = ref(false)
const conflicts = computed(() => initial.value.filter(({ change }) => change === 'CONFLICT'))
const visible = computed(() => pull.value?.changes.filter((entry) => showUnchanged.value || entry.change !== 'UNCHANGED') ?? [])
const actions = computed(() => (['KEEP_MINE', 'USE_THEIRS', 'SKIP'] as const).map((value) => ({ value, title: t(`sync.${value}`) })))

async function run(operation: () => Promise<void>): Promise<void> {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    await operation()
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

function previewPull(file?: File): Promise<void> {
  return run(async () => {
    share.value = null
    notice.value = ''
    let result
    if (file) {
      const form = new FormData()
      form.append('file', file)
      result = await api<Pull>('POST', '/catalogue-sync/file-preview', form)
    } else result = await api<Pull>('POST', '/catalogue-sync/pull-preview')
    initial.value = result.changes
    choices.value = {}
    defaultChoice.value = 'KEEP_MINE'
    showUnchanged.value = false
    pull.value = result
  })
}

function chooseFile(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.item(0)
  if (file) void previewPull(file)
  input.value = ''
}

async function reviewChoices(): Promise<void> {
  if (!pull.value) return
  await run(async () => {
    const selected = conflicts.value.flatMap((row) => {
      const value = choices.value[row.key]
      if (!value) return []
      return row.reason === 'ADOPTION' && value !== 'SKIP'
        ? [{ key: row.key, action: 'ADOPT', entityId: value }]
        : [{ key: row.key, action: value }]
    })
    pull.value = await api<Pull>('POST', '/catalogue-sync/resolve-preview', {
      previewId: pull.value?.previewId, choices: selected, conflictDefault: defaultChoice.value,
    })
  })
}

async function apply(): Promise<void> {
  if (!pull.value) return
  await run(async () => {
    const result = await api<{ changed: number }>('POST', '/catalogue-sync/apply', { previewId: pull.value?.previewId })
    notice.value = t('sync.applied', { count: result.changed })
    pull.value = null
  })
}

function previewShare(fileOnly: boolean): Promise<void> {
  return run(async () => {
    pull.value = null
    pr.value = null
    notice.value = ''
    share.value = await api<Share>('POST', '/catalogue-sync/share-preview', { fileOnly })
  })
}

function download(): void {
  if (!share.value) return
  const blob = new Blob([JSON.stringify(share.value.document, null, 2) + '\n'], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'catalogue.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function openPr(): Promise<void> {
  if (!share.value?.canOpenPr) return
  await run(async () => {
    const result = await api<{ url: string }>('POST', '/catalogue-sync/share-pr', { previewId: share.value?.previewId })
    pr.value = result.url
  })
}

onMounted(() => run(async () => { status.value = await api('GET', '/catalogue-sync/status') }))
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="monet-actions monet-after">
      <button
        v-if="status?.runtime"
        @click="previewPull()"
        type="button"
        class="monet-button monet-button--primary"
        :disabled="saving"
      >
        {{ t('sync.check') }}
      </button>
      <button
        v-if="status?.runtime"
        @click="previewShare(false)"
        type="button"
        class="monet-button"
        :disabled="saving"
      >
        {{ t('sync.share') }}
      </button>
      <button
        @click="fileInput?.click()"
        type="button"
        class="monet-button monet-button--quiet"
        :disabled="saving"
      >
        {{ t('sync.importFile') }}
      </button>
      <button
        @click="previewShare(true)"
        type="button"
        class="monet-button monet-button--quiet"
        :disabled="saving"
      >
        {{ t('sync.exportFile') }}
      </button>
      <input ref="fileInput" type="file" accept="application/json,.json" hidden @change="chooseFile" />
    </div>
    <progress v-if="saving" class="monet-progress" :aria-label="t('common.loading')"></progress>
    <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">{{ error }}</div>
    <div v-if="notice" class="monet-after monet-notice monet-notice--success" role="status">{{ notice }}</div>
    <UiDialog
      :model-value="Boolean(pull)"
      @update:model-value="pull = null"
      :title="t('sync.pullPreview')"
      placement="editor"
      wide
      :busy="saving"
    >
      <div v-if="pull" class="monet-stack">
        <div class="monet-stack">
          <p class="monet-after">{{ t('sync.commit', { commit: pull.commit }) }}</p>
          <div class="monet-actions monet-after">
            <span v-for="(count, change) in pull.counts" :key="change" class="monet-status">
              {{ t(`sync.${change}`) }} · {{ count }}
            </span>
          </div>
          <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">
            {{ error }}
          </div>
          <UiSelect
            v-if="!pull.reviewed && conflicts.some((row) => row.reason === 'EDIT')"
            v-model="defaultChoice"
            :disabled="saving"
            :label="t('sync.defaultChoice')"
            :items="actions"
          />
          <label class="monet-check">
            <input type="checkbox" v-model="showUnchanged" />
            {{ t('sync.showUnchanged') }}
          </label>
          <ul class="monet-list" role="list">
            <li v-for="row in visible" :key="row.key">
              <strong>{{ row.name }}</strong>
              <p class="monet-muted">
                {{ t(`sync.${row.change}`) }}
                <template v-if="row.reason">· {{ t(`sync.reason.${row.reason}`) }}</template>
              </p>
              <p v-if="row.effectiveChange" class="monet-small">
                {{
                  t('sync.precedence', {
                    previous: row.effectiveChange.previous,
                    next: row.effectiveChange.next,
                  })
                }}
              </p>
              <UiSelect
                v-if="!pull.reviewed && row.reason === 'EDIT'"
                v-model="choices[row.key]"
                :label="t('sync.choice')"
                :disabled="saving"
                :items="actions"
                :empty="t('common.none')"
              />
              <UiSelect
                v-if="!pull.reviewed && row.reason === 'ADOPTION'"
                v-model="choices[row.key]"
                :label="t('sync.adopt')"
                :disabled="saving"
                :items="[
                  { value: 'SKIP', title: t('sync.SKIP') },
                  ...(row.candidates ?? []).map(({ id, name }) => ({
                    value: id,
                    title: `${name} · ${id.slice(-6)}`,
                  })),
                ]"
              />
              <details>
                <summary>{{ t('sync.values') }}</summary>
                <p v-if="row.local" class="monet-strong">{{ t('sync.mine') }}</p>
                <pre v-if="row.local">{{ JSON.stringify(row.local, null, 2) }}</pre>
                <p v-if="row.base" class="monet-strong">{{ t('sync.base') }}</p>
                <pre v-if="row.base">{{ JSON.stringify(row.base, null, 2) }}</pre>
                <p class="monet-strong">{{ t('sync.theirs') }}</p>
                <pre>{{ JSON.stringify(row.remote, null, 2) }}</pre>
              </details>
            </li>
          </ul>
        </div>
        <footer class="monet-form__footer">
          <button @click="pull = null" type="button" class="monet-button" :disabled="saving">
            {{ t('common.cancel') }}
          </button>
          <div class="monet-spacer" aria-hidden="true"></div>
          <button
            v-if="!pull.reviewed && conflicts.length"
            @click="reviewChoices"
            type="button"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="saving"
          >
            {{ t('sync.reviewChoices') }}
          </button>
          <button
            v-else
            @click="apply"
            type="button"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="saving"
          >
            {{ t('sync.apply') }}
          </button>
        </footer>
      </div>
    </UiDialog>
    <UiDialog
      :model-value="Boolean(share)"
      @update:model-value="share = null"
      :title="t('sync.sharePreview')"
      placement="editor"
      wide
      :busy="saving"
    >
      <div v-if="share" class="monet-stack">
        <div class="monet-stack">
          <p v-if="share.commit">{{ t('sync.commit', { commit: share.commit }) }}</p>
          <p class="monet-after">{{ t('sync.shareCount', { count: share.changes.length }) }}</p>
          <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">
            {{ error }}
          </div>
          <a v-if="pr" :href="pr" target="_blank" rel="noopener noreferrer">{{ t('sync.viewPr') }}</a>
          <ul v-if="share.changes.length" class="monet-after monet-list monet-action-list" role="list">
            <li v-for="row in share.changes" :key="row.key">
              <strong>{{ row.name }}</strong>
              <p class="monet-muted">{{ t(`sync.kind.${row.kind}`) }}</p>
            </li>
          </ul>
          <details>
            <summary>{{ t('sync.exactFile') }}</summary>
            <pre>{{ JSON.stringify(share.document, null, 2) }}</pre>
          </details>
        </div>
        <footer class="monet-form__footer">
          <button @click="share = null" type="button" class="monet-button" :disabled="saving">
            {{ t('common.close') }}
          </button>
          <div class="monet-spacer" aria-hidden="true"></div>
          <button @click="download" type="button" class="monet-button" :disabled="saving">
            {{ t('sync.download') }}
          </button>
          <button
            v-if="share.canOpenPr && !pr"
            @click="openPr"
            type="button"
            class="monet-button monet-button--primary"
            :aria-busy="saving"
            :disabled="saving"
          >
            {{ t('sync.openPr') }}
          </button>
        </footer>
      </div>
    </UiDialog>
  </section>
</template>

<style scoped>
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: .8rem;
}
</style>
