<script setup lang="ts">
import { X } from '@lucide/vue'
import { DialogClose, DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, DialogTrigger } from 'reka-ui'
import { useSlots, watch } from 'vue'
import { useI18n } from 'vue-i18n'

defineProps<{ title: string; placement: 'dock' | 'profile' | 'quick-add' | 'editor'; busy?: boolean; wide?: boolean }>()
const open = defineModel<boolean>({ required: true })
const { t } = useI18n()
const slots = useSlots()
let returnFocus: HTMLElement | null = null
watch(open, (visible) => {
  if (visible && !slots.trigger && document.activeElement instanceof HTMLElement) {
    returnFocus = document.activeElement
  }
}, { immediate: true, flush: 'sync' })

function restoreFocus(event: Event) {
  if (slots.trigger || !returnFocus || returnFocus === document.body) return
  const element = returnFocus.isConnected && !returnFocus.matches(':disabled')
    ? returnFocus : document.getElementById('main-content')
  if (!element) return
  event.preventDefault()
  element.focus()
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogTrigger v-if="$slots.trigger" as-child><slot name="trigger" /></DialogTrigger>
    <DialogPortal to="body">
      <DialogOverlay class="monet-dialog-scrim" />
      <DialogContent
        class="monet-dialog"
        :class="[`monet-dialog--${placement}`, { 'monet-dialog--wide': wide }]"
        :aria-describedby="undefined"
        aria-modal="true"
        @escape-key-down="busy && $event.preventDefault()"
        @pointer-down-outside="busy && $event.preventDefault()"
        @close-auto-focus="restoreFocus"
      >
        <div class="monet-dialog__heading">
          <DialogTitle>{{ title }}</DialogTitle>
          <DialogClose as-child>
            <button type="button" class="monet-icon-button" :aria-label="t('common.close')" :disabled="busy">
              <X :size="18" aria-hidden="true" />
            </button>
          </DialogClose>
        </div>
        <slot />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.monet-dialog-scrim {
  position: fixed;
  z-index: 2500;
  inset: 0;
  background: var(--monet-scrim);
}

.monet-dialog {
  position: fixed;
  z-index: 2501;
  inset: 50% auto auto 50%;
  width: min(24rem, calc(100% - 2rem));
  max-height: calc(100dvh - 2rem);
  transform: translate(-50%, -50%);
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--monet-control-border);
  border-block-start: 3px solid var(--monet-signal);
  padding: 1rem;
  background: var(--monet-surface);
  color: var(--monet-text);
  font: 1rem/1.5 var(--monet-font);
  box-shadow: 0 8px 24px rgb(0 0 0 / 20%);
}

.monet-dialog__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}

.monet-dialog__heading h2 {
  margin: 0;
  font-size: 1.25rem;
  line-height: 1.25;
}

.monet-dialog--profile {
  inset: calc(env(safe-area-inset-top) + 56px) max(24px, env(safe-area-inset-right)) auto auto;
  width: min(19.5rem, calc(100% - 2rem));
  max-height: calc(100dvh - env(safe-area-inset-top) - 72px);
  transform: none;
}

.monet-dialog--quick-add {
  inset: auto max(24px, env(safe-area-inset-right)) calc(env(safe-area-inset-bottom) + var(--monet-quick-add) + 32px) auto;
  max-height: calc(100dvh - env(safe-area-inset-bottom) - var(--monet-quick-add) - 48px);
  transform: none;
}

.monet-dialog--editor {
  width: min(36rem, calc(100% - 2rem));
}

.monet-dialog--wide {
  width: min(48rem, calc(100% - 2rem));
}

@media (max-width: 959px) {
  .monet-dialog {
    inset: auto 0 0;
    width: auto;
    max-height: calc(100dvh - env(safe-area-inset-top) - 1rem);
    padding-inline: max(1rem, env(safe-area-inset-left)) max(1rem, env(safe-area-inset-right));
    padding-block-end: calc(1rem + env(safe-area-inset-bottom));
    transform: none;
  }
}
</style>
