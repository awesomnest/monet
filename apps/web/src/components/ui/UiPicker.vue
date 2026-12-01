<script setup lang="ts">
import { ChevronDown, X } from '@lucide/vue'
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ComboboxAnchor, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxRoot, ComboboxTrigger } from 'reka-ui'

const props = defineProps<{ label: string; items: readonly { value: string; title: string }[]; placeholder?: string; disabled?: boolean; clearable?: boolean }>()
const value = defineModel<string | null>({ required: true })
const { t } = useI18n()
const id = useId()
const display = (selected: string | null) => props.items.find((item) => item.value === selected)?.title ?? ''
const open = ref(false)
const text = ref('')
const selectedTitle = computed(() => display(value.value))
watch(selectedTitle, (title) => { if (!open.value) text.value = title }, { immediate: true })
</script>

<template>
  <div class="monet-control">
    <label :for="id">{{ label }}</label>
    <ComboboxRoot v-model="value" v-model:open="open" :disabled="disabled" open-on-click>
      <ComboboxAnchor class="picker-anchor">
        <ComboboxInput :id="id" v-model="text" class="monet-control__input" :display-value="display" :placeholder="placeholder" />
        <button v-if="clearable && value" type="button" class="monet-icon-button monet-button--quiet" :disabled="disabled"
          :aria-label="t('common.clearField', { field: label })" @click="value = null">
          <X :size="16" aria-hidden="true" />
        </button>
        <ComboboxTrigger class="monet-icon-button monet-button--quiet" :aria-label="label">
          <ChevronDown :size="18" aria-hidden="true" />
        </ComboboxTrigger>
      </ComboboxAnchor>
      <ComboboxContent class="picker-options">
        <ComboboxEmpty class="picker-option">{{ t('common.empty') }}</ComboboxEmpty>
        <ComboboxItem v-for="item in items" :key="item.value" :value="item.value" :text-value="item.title" class="picker-option">
          {{ item.title }}
        </ComboboxItem>
      </ComboboxContent>
    </ComboboxRoot>
  </div>
</template>

<style scoped>
.picker-anchor { display: flex; border: 1px solid var(--monet-control-border); background: var(--monet-surface); }
.picker-anchor input { flex: 1; border: 0; }
.picker-anchor:focus-within { outline: 2px solid var(--monet-focus); }
.picker-options { max-height: 14rem; overflow: auto; border: 1px solid var(--monet-control-border); background: var(--monet-surface); }
.picker-option { min-height: var(--monet-touch); padding: 0.625rem; overflow-wrap: anywhere; }
.picker-option[data-highlighted], .picker-option[data-state='checked'] { background: var(--monet-selection); color: var(--monet-accent); }
</style>
