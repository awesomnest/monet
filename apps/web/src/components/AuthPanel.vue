<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<template>
  <section class="auth-panel">
    <h1>{{ title }}</h1>
    <slot />
  </section>
</template>

<style>
.auth-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  width: min(100%, 28rem);
  margin: clamp(1rem, 5vh, 4rem) auto;
  border: 1px solid var(--monet-divider);
  padding: clamp(1rem, 4vw, 2rem);
  background: var(--monet-surface);
  color: var(--monet-text);
  font: 1rem/1.5 var(--monet-font);
}

.auth-panel h1 {
  font-size: clamp(1.5rem, 4vw, 2rem);
  line-height: 1.2;
  overflow-wrap: anywhere;
}

.auth-panel form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
}

.auth-panel .auth-note {
  border-inline-start: 3px solid currentColor;
  padding: 0.5rem 0.75rem;
  background: var(--monet-canvas);
  color: var(--monet-muted);
}

.auth-panel .auth-note--success { color: var(--monet-success); }
.auth-panel .auth-note--error { color: var(--monet-error); }
</style>
