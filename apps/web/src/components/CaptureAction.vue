<script setup lang="ts">
import { ArrowRightLeft, Plus, QrCode, ReceiptText } from '@lucide/vue'
import { onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useAuthStore } from '@/stores/auth'

const HOLD_MS = 450
const MOVE_THRESHOLD_PX = 12

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const { t } = useI18n()
const open = ref(false)

let holdTimer: ReturnType<typeof setTimeout> | undefined
let holdTriggered = false
let startX = 0
let startY = 0

function clearHold(): void {
  if (holdTimer !== undefined) {
    clearTimeout(holdTimer)
    holdTimer = undefined
  }
}

function openMenu(): void {
  clearHold()
  open.value = true
}

function goToScanner(): void {
  open.value = false
  if (route.name === 'upload') {
    if (route.query.camera !== '1') {
      void router.replace({ name: 'upload', query: { ...route.query, camera: '1' } })
    }
    window.dispatchEvent(new CustomEvent('monet:open-scanner'))
    return
  }
  void router.push({ name: 'upload', query: { camera: '1' } })
}

function onPointerDown(event: PointerEvent): void {
  if (event.button === 2) return
  holdTriggered = false
  startX = event.clientX
  startY = event.clientY
  clearHold()
  holdTimer = setTimeout(() => {
    holdTriggered = true
    open.value = true
  }, HOLD_MS)
}

function onPointerMove(event: PointerEvent): void {
  if (holdTimer === undefined) return
  if (Math.hypot(event.clientX - startX, event.clientY - startY) > MOVE_THRESHOLD_PX) {
    clearHold()
  }
}

function onPointerEnd(): void {
  clearHold()
}

function onTapClick(): void {
  if (holdTriggered) {
    holdTriggered = false
    return
  }
  goToScanner()
}

watch([() => route.name, () => route.query.capture], ([name, capture]) => {
  if (name === 'upload' && capture === '1') {
    open.value = true
    void router.replace({ name: 'upload', query: { ...route.query, capture: undefined } })
  }
}, { immediate: true })

onBeforeUnmount(clearHold)
</script>

<template>
  <button
    type="button"
    class="monet-icon-button monet-button--primary capture-action"
    :aria-label="t('capture.scanTapLabel')"
    :aria-expanded="open"
    aria-haspopup="dialog"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerEnd"
    @pointercancel="onPointerEnd"
    @pointerleave="onPointerEnd"
    @contextmenu.prevent="openMenu"
    @keydown.shift.f10.prevent="openMenu"
    @click="onTapClick"
  >
    <Plus :size="24" aria-hidden="true" />
  </button>

  <UiDialog v-model="open" :title="t('capture.quickAdd')" placement="quick-add">
    <div class="capture-actions">
      <RouterLink class="monet-button" :to="{ name: 'upload', query: { camera: '1' } }" @click="open = false">
        <QrCode :size="20" aria-hidden="true" />{{ t('receipts.upload.scan') }}
      </RouterLink>
      <RouterLink class="monet-button" :to="{ name: 'upload' }" @click="open = false">
        <ReceiptText :size="20" aria-hidden="true" />{{ t('capture.receipt') }}
      </RouterLink>
      <RouterLink
        v-if="auth.canUseMoney"
        class="monet-button"
        :to="{ name: 'transactions', query: { ...(route.name === 'transactions' ? route.query : {}), new: '1' } }"
        @click="open = false"
      >
        <ArrowRightLeft :size="20" aria-hidden="true" />{{ t('capture.transaction') }}
      </RouterLink>
    </div>
  </UiDialog>
</template>

<style scoped>
.capture-action {
  position: fixed;
  z-index: 5;
  inset-inline-end: max(var(--shell-gutter), env(safe-area-inset-right));
  inset-block-end: calc(var(--shell-dock, 0px) + env(safe-area-inset-bottom) + 16px);
  width: var(--monet-quick-add);
  height: var(--monet-quick-add);
  box-shadow: 0 2px 6px rgb(0 0 0 / 25%);
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}

.capture-actions {
  display: grid;
  gap: 0.5rem;
}

.capture-actions > a {
  justify-content: start;
  min-height: 48px;
}
</style>
