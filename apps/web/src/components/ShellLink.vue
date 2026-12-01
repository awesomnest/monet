<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'

defineOptions({ inheritAttrs: false })
defineProps<{ to: RouteLocationRaw; selected: boolean }>()
</script>

<template>
  <RouterLink v-slot="{ href, navigate, isExactActive }" :to="to" custom>
    <a v-bind="$attrs" :href="href" :aria-current="isExactActive ? 'page' : selected ? 'location' : undefined" @click="navigate">
      <slot />
    </a>
  </RouterLink>
</template>
