<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AiCheckItemState, AiCheckRunStatus, AiCheckSnapshot } from '@/api/types'
import type { SocketConnectionState } from '@/composables/useAiCheckSocket'
import { errorText } from '@/utils/errors'

const props = defineProps<{
  snapshot: AiCheckSnapshot
  connectionState: SocketConnectionState
}>()

const emit = defineEmits<{
  dismiss: []
}>()

const { t } = useI18n()

const counts = computed(() => props.snapshot.counts)
const processedCount = computed(
  () => counts.value.suggested + counts.value.unmatched + counts.value.rejected + counts.value.failed,
)
const activeCount = computed(() => counts.value.queued + counts.value.processing)
const finished = computed(() =>
  ['COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED'].includes(props.snapshot.status),
)

function runTone(status: AiCheckRunStatus): string {
  if (status === 'COMPLETED') return 'monet-status--success'
  if (status === 'FAILED') return 'monet-status--error'
  if (status === 'COMPLETED_WITH_ERRORS' || status === 'RETRYING') return 'monet-status--warning'
  return ''
}

function itemTone(state: AiCheckItemState): string {
  if (state === 'SUGGESTED') return 'monet-status--success'
  if (state === 'REJECTED' || state === 'FAILED') return 'monet-status--error'
  if (state === 'RETRYING') return 'monet-status--warning'
  return ''
}

function socketTone(state: SocketConnectionState): string {
  if (state === 'connected') return 'monet-status--success'
  if (state === 'reconnecting') return 'monet-status--warning'
  return ''
}
</script>

<template>
  <section class="monet-panel monet-stack ai-live" aria-live="polite">
    <div class="monet-toolbar ai-live__header">
      <div class="monet-actions">
        <h2>{{ t('inbox.aiLive.title') }}</h2>
        <span class="monet-status" :class="runTone(snapshot.status)">
          {{ t(`inbox.aiLive.runStatus.${snapshot.status}`) }}
        </span>
        <span class="monet-status" :class="socketTone(connectionState)">
          {{ t(`inbox.aiLive.socket.${connectionState}`) }}
        </span>
      </div>
      <button v-if="finished" type="button" class="monet-button monet-button--quiet" @click="emit('dismiss')">
        {{ t('common.close') }}
      </button>
    </div>

    <div v-if="counts.total > 0" class="monet-stack">
      <div class="monet-actions monet-between">
        <span class="monet-number">{{ t('inbox.aiLive.progressSummary', { processed: processedCount, total: counts.total }) }}</span>
        <span v-if="activeCount > 0" class="monet-muted monet-number">
          {{ t('inbox.aiLive.inQueue', { count: activeCount }) }}
        </span>
      </div>
      <progress class="monet-progress" :value="processedCount" :max="counts.total" />
      <div class="monet-actions ai-live__counts">
        <span class="monet-status monet-status--success monet-number">
          {{ t('inbox.aiLive.counts.suggested', { count: counts.suggested }) }}
        </span>
        <span class="monet-status monet-number">
          {{ t('inbox.aiLive.counts.unmatched', { count: counts.unmatched }) }}
        </span>
        <span v-if="counts.processing > 0" class="monet-status monet-number">
          {{ t('inbox.aiLive.counts.processing', { count: counts.processing }) }}
        </span>
        <span v-if="counts.queued > 0" class="monet-status monet-number">
          {{ t('inbox.aiLive.counts.queued', { count: counts.queued }) }}
        </span>
        <span v-if="counts.retrying > 0" class="monet-status monet-status--warning monet-number">
          {{ t('inbox.aiLive.counts.retrying', { count: counts.retrying }) }}
        </span>
        <span v-if="counts.rejected > 0" class="monet-status monet-status--error monet-number">
          {{ t('inbox.aiLive.counts.rejected', { count: counts.rejected }) }}
        </span>
        <span v-if="counts.failed > 0" class="monet-status monet-status--error monet-number">
          {{ t('inbox.aiLive.counts.failed', { count: counts.failed }) }}
        </span>
      </div>
    </div>

    <p
      v-if="snapshot.lastError"
      class="monet-notice"
      :class="snapshot.status === 'RETRYING' || snapshot.lastError.rateLimited ? 'monet-notice--warning' : 'monet-notice--error'"
      role="alert"
    >
      {{ errorText({ code: snapshot.lastError.code }, t) }}
    </p>

    <details v-if="snapshot.recentItems.length" :open="snapshot.status === 'RUNNING' || snapshot.recentItems.length <= 8">
      <summary>{{ t('inbox.aiLive.recentActivity', { count: snapshot.recentItems.length }) }}</summary>
      <ul class="monet-list ai-live__feed" role="list">
        <li v-for="item in snapshot.recentItems" :key="item.inboxItemId" class="ai-live__row">
          <div class="ai-live__item">
            <strong>{{ item.rawName }}</strong>
            <span v-if="item.merchantName" class="monet-muted"> · {{ item.merchantName }}</span>
            <p v-if="item.state === 'SUGGESTED' && item.productName" class="monet-muted monet-number">
              {{ t('inbox.aiLive.suggestedLine', {
                product: item.productName,
                confidence: Math.round((item.confidence ?? 0) * 100),
              }) }}
            </p>
            <p v-else-if="item.error" class="monet-error">
              {{ errorText({ code: item.error }, t) }}
            </p>
          </div>
          <span class="monet-status" :class="itemTone(item.state)">
            {{ t(`inbox.aiLive.itemState.${item.state}`) }}
          </span>
        </li>
      </ul>
    </details>
  </section>
</template>

<style scoped>
.ai-live__header {
  margin-block-end: 0;
}
.ai-live__counts {
  gap: 0.375rem;
}
.ai-live__feed {
  max-height: 14rem;
  overflow-y: auto;
  margin-block-start: 0.5rem;
}
.ai-live__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.ai-live__item {
  min-width: 0;
  flex: 1 1 12rem;
}
</style>
