<script setup lang="ts" generic="T extends string | boolean | null | undefined">
import { useId } from 'vue'

defineOptions({ inheritAttrs: false })
defineProps<{ label: string; items: readonly { value: NonNullable<T>; title: string }[]; empty?: string; hint?: string }>()
const value = defineModel<T>({ required: true })
const id = useId()
</script>

<template>
  <div class="monet-control">
    <label :for="id">{{ label }}</label>
    <select :id="id" v-model="value" class="monet-control__input" :aria-describedby="hint ? `${id}-hint` : undefined" v-bind="$attrs">
      <option v-if="empty !== undefined" :value="null">{{ empty }}</option>
      <option v-for="item in items" :key="String(item.value)" :value="item.value">{{ item.title }}</option>
    </select>
    <small v-if="hint" :id="`${id}-hint`">{{ hint }}</small>
  </div>
</template>
