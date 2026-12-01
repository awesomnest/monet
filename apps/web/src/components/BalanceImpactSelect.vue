<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import UiSelect from '@/components/ui/UiSelect.vue'

defineProps<{ disabled?: boolean }>()
const value = defineModel<boolean>({ required: true })
const { t } = useI18n()
</script>

<template>
  <UiSelect v-model="value" :disabled="disabled" :label="t('balance.change')"
    :items="[{ title: t('common.yes'), value: true }, { title: t('balance.recordOnly'), value: false }]" />
</template>
