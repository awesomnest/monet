<script setup lang="ts">
import UiSelect from '@/components/ui/UiSelect.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, ApiError } from '@/api/client'
import {
  AI_CATALOGUE_LANGUAGES,
  AI_PROVIDERS,
  AI_REASONING_MODES,
  type AiCatalogueLanguage,
  type AiConnectionTestResult,
  type AiInboxCheckResult,
  type AiModelTestResult,
  type AiProvider,
  type AiReasoningMode,
  type AiSettings,
} from '@/api/types'
import AiCheckStatusPanel from '@/components/AiCheckStatusPanel.vue'
import { useAiCheckSocket } from '@/composables/useAiCheckSocket'
import { errorText } from '@/utils/errors'

const DEFAULT_BATCH_SIZE = 100
const DEFAULT_RETRY_INTERVAL_MINUTES = 60
const DEFAULT_REASONING_MODE: AiReasoningMode = 'BALANCED'
const DEFAULT_CATALOGUE_LANGUAGE: AiCatalogueLanguage = 'SK'

const { t } = useI18n()
const aiSocket = useAiCheckSocket()
const settings = ref<AiSettings | null>(null)
const provider = ref<AiProvider>('OFF')
const model = ref('')
const endpoint = ref('')
const batchSize = ref(String(DEFAULT_BATCH_SIZE))
const retryInterval = ref(String(DEFAULT_RETRY_INTERVAL_MINUTES))
const reasoningMode = ref<AiReasoningMode>(DEFAULT_REASONING_MODE)
const catalogueLanguage = ref<AiCatalogueLanguage>(DEFAULT_CATALOGUE_LANGUAGE)
const apiKey = ref('')
const removeKey = ref(false)
const busy = ref(false)
const testing = ref(false)
const checkingInbox = ref(false)
const saved = ref(false)
const error = ref('')
const testSucceeded = ref(false)
const testError = ref('')
const testModels = ref<AiModelTestResult[]>([])
const checkStatus = ref('')
const checkError = ref('')
const dismissedRunId = ref<string | null>(null)
const showLiveStatus = computed(() =>
  Boolean(
    aiSocket.snapshot.value &&
      aiSocket.snapshot.value.status !== 'IDLE' &&
      aiSocket.snapshot.value.counts.total > 0 &&
      aiSocket.snapshot.value.runId !== dismissedRunId.value,
  ),
)

const options = computed(() =>
  AI_PROVIDERS.map((value) => ({ value, title: t(`settings.aiSettings.providers.${value}`) })),
)
const reasoningOptions = computed(() =>
  AI_REASONING_MODES.map((value) => ({ value, title: t(`settings.aiSettings.reasoningModes.${value}`) })),
)
const catalogueLanguageOptions = computed(() =>
  AI_CATALOGUE_LANGUAGES.map((value) => ({ value, title: t(`settings.aiSettings.catalogueLanguages.${value}`) })),
)
const keys = {
  OPENAI: 'OPENAI_API_KEY',
  AZURE_OPENAI: 'AZURE_OPENAI_API_KEY',
  GEMINI: 'GEMINI_API_KEY',
  GROQ: 'GROQ_API_KEY',
  LOCAL: 'LOCAL_AI_API_KEY',
} as const
const keyName = computed(() => provider.value === 'OFF' ? '' : keys[provider.value])
const needsEndpoint = computed(() => provider.value === 'AZURE_OPENAI' || provider.value === 'LOCAL')
const keySource = computed(() => settings.value?.aiProvider === provider.value ? settings.value.aiApiKeySource : undefined)
const hasSavedKey = computed(() => settings.value?.aiApiKeySource === 'saved' || settings.value?.aiApiKeySource === 'unreadable')
const keyHint = computed(() => t(`settings.aiSettings.keyHints.${keySource.value ?? (provider.value === 'LOCAL' ? 'optional' : 'required')}`))
const modelLabel = computed(() => t(provider.value === 'AZURE_OPENAI'
  ? 'settings.aiSettings.deployment' : 'settings.aiSettings.model'))
const modelPlaceholder = computed(() => {
  if (provider.value === 'OPENAI') return 'gpt-4.1-mini'
  if (provider.value === 'GEMINI') return 'gemini-2.5-flash, gemini-2.5-flash-lite'
  if (provider.value === 'GROQ') return 'llama-3.3-70b-versatile, llama-3.1-8b-instant'
  return undefined
})
const endpointPlaceholder = computed(() => provider.value === 'AZURE_OPENAI'
  ? 'https://resource.openai.azure.com' : 'https://local-ai.example.com/v1')

const parsedModels = computed(() => {
  const seen = new Set<string>()
  const list: string[] = []
  for (const part of model.value.split(',')) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    list.push(trimmed)
  }
  return list
})

const parsedBatchSize = computed<number | null>(() => {
  const text = String(batchSize.value).trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isInteger(value) && value >= 1 && value <= 100 ? value : null
})

const parsedRetryInterval = computed<number | null>(() => {
  const text = String(retryInterval.value).trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isInteger(value) && (value === 0 || (value >= 5 && value <= 1440)) ? value : null
})

const modelsValid = computed(() => parsedModels.value.length >= 1 && parsedModels.value.length <= 10)
const canTest = computed(() => provider.value !== 'OFF' && modelsValid.value && (!needsEndpoint.value || Boolean(endpoint.value.trim())))
const valid = computed(() =>
  provider.value === 'OFF'
  || (canTest.value && parsedBatchSize.value !== null && parsedRetryInterval.value !== null),
)
const canCheckInbox = computed(() =>
  Boolean(settings.value && provider.value !== 'OFF' && settings.value.aiProvider === provider.value && settings.value.aiReady),
)
const testPartial = computed(() =>
  testSucceeded.value && testModels.value.length > 1 && testModels.value.some((entry) => !entry.ok),
)
const testNoticeClass = computed(() => {
  if (!testSucceeded.value) return 'monet-notice--error'
  return testPartial.value ? 'monet-notice--warning' : 'monet-notice--success'
})
const testSummary = computed(() => {
  if (!testSucceeded.value) return testError.value
  if (testPartial.value) {
    const passed = testModels.value.filter((entry) => entry.ok).length
    return t('settings.aiSettings.testPartial', { passed, total: testModels.value.length })
  }
  return t('settings.aiSettings.testSuccess')
})

function modelErrorText(code?: string): string {
  if (!code) return t('settings.aiSettings.testErrors.AI_PROVIDER_UNAVAILABLE')
  const key = `settings.aiSettings.testErrors.${code}`
  const translated = t(key, { name: keyName.value })
  return translated !== key ? translated : code
}

function parseTestModels(value: unknown): AiModelTestResult[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const record = entry as Record<string, unknown>
    if (typeof record.model !== 'string' || typeof record.ok !== 'boolean') return []
    return [{
      model: record.model,
      ok: record.ok,
      ...(typeof record.error === 'string' ? { error: record.error as AiModelTestResult['error'] } : {}),
    }]
  })
}

function selectProvider(value: AiProvider) {
  provider.value = value
  const sameProvider = settings.value?.aiProvider === value
  model.value = sameProvider ? settings.value?.aiModel ?? '' : ''
  endpoint.value = sameProvider ? settings.value?.aiEndpoint ?? '' : ''
  batchSize.value = String(sameProvider ? settings.value?.aiBatchSize ?? DEFAULT_BATCH_SIZE : DEFAULT_BATCH_SIZE)
  retryInterval.value = String(sameProvider ? settings.value?.aiRetryIntervalMinutes ?? DEFAULT_RETRY_INTERVAL_MINUTES : DEFAULT_RETRY_INTERVAL_MINUTES)
  reasoningMode.value = sameProvider ? settings.value?.aiReasoningMode ?? DEFAULT_REASONING_MODE : DEFAULT_REASONING_MODE
  catalogueLanguage.value = sameProvider ? settings.value?.aiCatalogueLanguage ?? DEFAULT_CATALOGUE_LANGUAGE : DEFAULT_CATALOGUE_LANGUAGE
  apiKey.value = ''
  removeKey.value = false
  clearFeedback()
}

function clearFeedback() {
  saved.value = false
  testSucceeded.value = false
  testError.value = ''
  testModels.value = []
  checkStatus.value = ''
  checkError.value = ''
}

async function load() {
  busy.value = true
  saved.value = false
  error.value = ''
  try {
    settings.value = await api<AiSettings>('GET', '/settings')
    selectProvider(settings.value.aiProvider)
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

async function save() {
  if (!settings.value || !valid.value || busy.value || testing.value || checkingInbox.value) return
  busy.value = true
  clearFeedback()
  error.value = ''
  try {
    const key = apiKey.value.trim()
    settings.value = await api<AiSettings>('PUT', '/settings', {
      aiProvider: provider.value,
      aiModel: provider.value === 'OFF' ? null : parsedModels.value.join(', '),
      aiEndpoint: needsEndpoint.value ? endpoint.value.trim() : null,
      ...(provider.value !== 'OFF'
        ? {
          aiBatchSize: parsedBatchSize.value,
          aiRetryIntervalMinutes: parsedRetryInterval.value,
          ...(reasoningMode.value !== DEFAULT_REASONING_MODE || settings.value.aiReasoningMode !== undefined
            ? { aiReasoningMode: reasoningMode.value }
            : {}),
          ...(catalogueLanguage.value !== DEFAULT_CATALOGUE_LANGUAGE || settings.value.aiCatalogueLanguage !== undefined
            ? { aiCatalogueLanguage: catalogueLanguage.value }
            : {}),
        }
        : {}),
      ...(removeKey.value ? { aiApiKey: null } : key ? { aiApiKey: key } : {}),
      updatedAt: settings.value.updatedAt,
    })
    selectProvider(settings.value.aiProvider)
    saved.value = true
  } catch (failure) {
    error.value = errorText(failure, t)
  } finally {
    busy.value = false
  }
}

async function testConnection() {
  if (!canTest.value || busy.value || testing.value || checkingInbox.value) return
  testing.value = true
  error.value = ''
  testSucceeded.value = false
  testError.value = ''
  testModels.value = []
  try {
    const key = apiKey.value.trim()
    const result = await api<AiConnectionTestResult>('POST', '/settings/ai/test', {
      aiProvider: provider.value,
      aiModel: parsedModels.value.join(', '),
      ...(needsEndpoint.value ? { aiEndpoint: endpoint.value.trim() } : {}),
      ...(key && !removeKey.value ? { aiApiKey: key } : {}),
    })
    testSucceeded.value = true
    testModels.value = parseTestModels(result?.models)
  } catch (failure) {
    const code = failure && typeof failure === 'object' && 'code' in failure ? String((failure as { code: unknown }).code) : ''
    const specificKey = `settings.aiSettings.testErrors.${code}`
    const translated = code ? t(specificKey, { name: keyName.value }) : ''
    testError.value = translated && translated !== specificKey ? translated : errorText(failure, t)
    if (failure instanceof ApiError) {
      testModels.value = parseTestModels(failure.details?.models)
    }
  } finally {
    testing.value = false
  }
}

async function checkInboxNow() {
  if (!canCheckInbox.value || busy.value || testing.value || checkingInbox.value) return
  checkingInbox.value = true
  checkStatus.value = ''
  checkError.value = ''
  dismissedRunId.value = null
  aiSocket.connect()
  try {
    const result = await api<AiInboxCheckResult>('POST', '/settings/ai/check-inbox')
    checkStatus.value = result.queued > 0
      ? t('settings.aiSettings.checkInboxQueued', { count: result.queued })
      : t('settings.aiSettings.checkInboxEmpty')
  } catch (failure) {
    checkError.value = errorText(failure, t)
  } finally {
    checkingInbox.value = false
  }
}

watch(aiSocket.snapshot, (next, previous) => {
  if (next?.runId && next.runId !== previous?.runId) dismissedRunId.value = null
})

onMounted(load)
</script>

<template>
  <section class="monet-workspace monet-stack">
    <div class="ai-settings">
      <p class="monet-after">{{ t('settings.aiSettings.help') }}</p>
      <progress v-if="busy && !settings" class="monet-progress" :aria-label="t('common.loading')"></progress>
      <div v-if="error" class="monet-after monet-notice monet-notice--error" role="alert">
        {{ error }}
        <button @click="load" type="button" class="monet-button monet-button--quiet">
          {{ t('common.reload') }}
        </button>
      </div>
      <div v-if="saved" class="monet-after monet-notice monet-notice--success" role="status">
        {{ t('settings.aiSettings.saved') }}
      </div>
      <form v-if="settings" @submit.prevent="save" class="monet-form">
        <UiSelect
          :model-value="provider"
          :label="t('settings.aiSettings.provider')"
          :disabled="busy || testing || checkingInbox"
          @update:model-value="selectProvider"
          :items="options"
        />
        <template v-if="provider !== 'OFF'">
          <UiInput
            v-model="model"
            :label="modelLabel"
            :hint="t('settings.aiSettings.modelHint')"
            :placeholder="modelPlaceholder"
            :disabled="busy || testing || checkingInbox"
            maxlength="500"
            @input="clearFeedback"
          />
          <UiInput
            v-if="needsEndpoint"
            v-model="endpoint"
            :label="t('settings.aiSettings.endpoint')"
            :hint="hasSavedKey && keySource ? t('settings.aiSettings.changeEndpoint') : undefined"
            :placeholder="endpointPlaceholder"
            :disabled="busy || testing || checkingInbox"
            type="url"
            maxlength="2048"
            @input="clearFeedback"
          />
          <div class="ai-settings__grid">
            <UiInput
              v-model="batchSize"
              :label="t('settings.aiSettings.batchSize')"
              :hint="t('settings.aiSettings.batchSizeHint')"
              :disabled="busy || testing || checkingInbox"
              inputmode="numeric"
              @input="clearFeedback"
            />
            <UiInput
              v-model="retryInterval"
              :label="t('settings.aiSettings.retryInterval')"
              :hint="t('settings.aiSettings.retryIntervalHint')"
              :disabled="busy || testing || checkingInbox"
              inputmode="numeric"
              @input="clearFeedback"
            />
            <UiSelect
              v-model="reasoningMode"
              :label="t('settings.aiSettings.reasoningMode')"
              :hint="t('settings.aiSettings.reasoningModeHint')"
              :disabled="busy || testing || checkingInbox"
              :items="reasoningOptions"
              @update:model-value="clearFeedback"
            />
            <UiSelect
              v-model="catalogueLanguage"
              :label="t('settings.aiSettings.catalogueLanguage')"
              :hint="t('settings.aiSettings.catalogueLanguageHint')"
              :disabled="busy || testing || checkingInbox"
              :items="catalogueLanguageOptions"
              @update:model-value="clearFeedback"
            />
          </div>
          <UiInput
            v-model="apiKey"
            :label="t('settings.aiSettings.apiKey')"
            :hint="keyHint"
            :disabled="busy || removeKey || testing || checkingInbox"
            type="password"
            autocomplete="new-password"
            maxlength="2048"
            @input="clearFeedback"
          />
          <label v-if="keySource === 'saved' || keySource === 'unreadable'" class="monet-check">
            <input v-model="removeKey" type="checkbox" :disabled="busy || testing || checkingInbox" @change="clearFeedback" />
            {{ t('settings.aiSettings.removeKey') }}
          </label>
          <div
            v-if="settings.aiProvider === provider && settings.aiReady === false"
            class="monet-after monet-notice"
            role="status"
          >
            {{ t('settings.aiSettings.incomplete') }}
          </div>
          <div
            v-if="testSucceeded || testError"
            class="monet-after monet-notice monet-stack"
            :class="testNoticeClass"
            role="status"
          >
            <p>{{ testSummary }}</p>
            <ul v-if="testModels.length > 1 || (testModels.length === 1 && !testSucceeded)" class="monet-list ai-settings__models" role="list">
              <li v-for="entry in testModels" :key="entry.model">
                <strong>{{ entry.model }}</strong>:
                {{ entry.ok ? t('settings.aiSettings.modelStatusOk') : modelErrorText(entry.error) }}
              </li>
            </ul>
          </div>
          <div
            v-if="checkStatus || checkError"
            class="monet-after monet-notice"
            :class="checkError ? 'monet-notice--error' : 'monet-notice--success'"
            role="status"
          >
            {{ checkError || checkStatus }}
          </div>
          <AiCheckStatusPanel
            v-if="showLiveStatus"
            class="monet-after"
            :snapshot="aiSocket.snapshot.value!"
            :connection-state="aiSocket.connectionState.value"
            @dismiss="dismissedRunId = aiSocket.snapshot.value?.runId ?? null"
          />
        </template>
        <p v-if="hasSavedKey && settings.aiProvider !== provider" class="monet-after monet-muted">
          {{ t('settings.aiSettings.changeProvider') }}
        </p>
        <div class="monet-actions">
          <button
            type="submit"
            class="monet-button monet-button--primary"
            :aria-busy="busy"
            :disabled="!valid || busy || testing || checkingInbox"
          >
            {{ t('common.save') }}
          </button>
          <button
            v-if="provider !== 'OFF'"
            type="button"
            class="monet-button"
            :aria-busy="testing"
            :disabled="!canTest || busy || testing || checkingInbox"
            @click="testConnection"
          >
            {{ t('settings.aiSettings.test') }}
          </button>
          <button
            v-if="canCheckInbox"
            type="button"
            class="monet-button"
            :aria-busy="checkingInbox"
            :disabled="busy || testing || checkingInbox"
            @click="checkInboxNow"
          >
            {{ t('settings.aiSettings.checkInbox') }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>

<style scoped>
.ai-settings {
  max-width: 40rem;
}
.ai-settings__grid {
  display: grid;
  gap: 1rem;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
}
.ai-settings__models {
  margin: 0;
  padding-inline-start: 1.25rem;
}
</style>
