<script setup lang="ts">
import { Eye, EyeOff } from '@lucide/vue'
import { ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'

defineProps<{
  label: string
  type: 'email' | 'password'
  autocomplete: string
  name: string
  autofocus?: boolean
  error?: string
}>()

const value = defineModel<string>({ required: true })
const { t } = useI18n()
const id = useId()
const visible = ref(false)
</script>

<template>
  <div class="monet-field">
    <label :for="id">{{ label }}</label>
    <div class="field-control">
      <input :id="id" v-model="value" :type="visible ? 'text' : type" :name="name" :autocomplete="autocomplete"
        :autofocus="autofocus" required :aria-invalid="error ? true : undefined" :aria-describedby="error ? `${id}-error` : undefined" />
      <button v-if="type === 'password'" type="button" class="monet-icon-button monet-button--quiet"
        :aria-label="`${t(visible ? 'password.hide' : 'password.show')} (${label})`" :aria-controls="id" @click="visible = !visible">
        <component :is="visible ? EyeOff : Eye" :size="18" aria-hidden="true" />
      </button>
    </div>
    <p v-if="error" :id="`${id}-error`" class="field-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.monet-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.375rem;
}

.monet-field label {
  font-size: 0.875rem;
  font-weight: 650;
}

.field-control {
  display: flex;
  align-items: center;
  border: 1px solid var(--monet-control-border);
  background: var(--monet-canvas);
}

.field-control:focus-within {
  outline: 2px solid var(--monet-focus);
  outline-offset: 1px;
}

.field-control:has([aria-invalid='true']) {
  border-color: var(--monet-error);
}

.field-control input {
  flex: 1;
  min-width: 0;
  width: 100%;
  min-height: var(--monet-touch);
  padding: 0.5rem 0.75rem;
  color: var(--monet-text);
  background: transparent;
  border: 0;
}

.field-control input:focus {
  outline: none;
}

.field-control button:focus-visible {
  outline-offset: -3px;
}

.field-error {
  color: var(--monet-error);
  font-size: 0.875rem;
}
</style>
