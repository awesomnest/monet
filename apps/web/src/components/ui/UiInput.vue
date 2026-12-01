<script setup lang="ts">
import { computed, useId } from 'vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ label: string; hint?: string; error?: string }>()
const value = defineModel<string>({ required: true })
const id = useId()
const description = computed(() => [props.hint && `${id}-hint`, props.error && `${id}-error`].filter(Boolean).join(' ') || undefined)
</script>

<template>
  <div class="monet-control">
    <label :for="id">{{ label }}</label>
    <input :id="id" v-model="value" class="monet-control__input" :aria-invalid="error ? true : undefined"
      :aria-describedby="description" v-bind="$attrs" />
    <small v-if="hint" :id="`${id}-hint`">{{ hint }}</small>
    <small v-if="error" :id="`${id}-error`" class="monet-field-error" role="alert">{{ error }}</small>
  </div>
</template>
