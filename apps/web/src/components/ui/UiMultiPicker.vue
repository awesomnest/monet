<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UiInput from './UiInput.vue'

const props = defineProps<{ label: string; items: readonly { id: string; name: string }[]; hint?: string }>()
const selected = defineModel<string[]>({ required: true })
const { t, locale } = useI18n()
const query = ref('')
const names = computed(() => props.items.filter(({ id }) => selected.value.includes(id)).map(({ name }) => name))
const matches = computed(() => props.items.filter(({ name }) => name.toLocaleLowerCase(locale.value).includes(query.value.trim().toLocaleLowerCase(locale.value))))
</script>

<template>
  <details class="multi-picker">
    <summary>
      <strong>{{ label }}</strong>
      <span v-if="names.length">{{ names.join(', ') }}</span>
    </summary>
    <fieldset>
      <legend class="monet-visually-hidden">{{ label }}</legend>
      <p v-if="hint" class="monet-muted">{{ hint }}</p>
      <UiInput v-if="items.length" v-model="query" type="search" :label="t('common.search')" />
      <div v-if="matches.length" class="multi-picker__options">
        <label v-for="item in matches" :key="item.id" class="monet-check">
          <input v-model="selected" type="checkbox" :value="item.id" />{{ item.name }}
        </label>
      </div>
      <p v-else>{{ t('common.empty') }}</p>
    </fieldset>
  </details>
</template>

<style scoped>
.multi-picker { border: 1px solid var(--monet-divider); }
summary { min-height: var(--monet-touch); padding: 0.625rem; overflow-wrap: anywhere; cursor: pointer; }
summary > span { margin-inline-start: 0.5rem; color: var(--monet-muted); }
fieldset { display: grid; min-width: 0; gap: 0.5rem; padding: 0.625rem; }
.multi-picker__options { max-height: 12rem; overflow: auto; }
</style>
