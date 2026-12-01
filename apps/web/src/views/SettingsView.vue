<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const { t } = useI18n()
const route = useRoute()
const auth = useAuthStore()
type SettingsSection = { name: string; label: string; admin?: boolean }
type SettingsGroup = { title: string; admin?: boolean; sections: SettingsSection[] }

const groups: SettingsGroup[] = [
  { title: 'shell.household', sections: [
    { name: 'settings-accounts', label: 'accounts.title' },
    { name: 'settings-persons', label: 'users.personsTab' },
    { name: 'settings-categories', label: 'categories.title' },
  ] },
  { title: 'shell.catalogue', sections: [
    { name: 'settings-catalogue', label: 'nav.products' },
  ] },
  { title: 'shell.access', sections: [
    { name: 'settings-users', label: 'users.usersTab', admin: true },
    { name: 'settings-notifications', label: 'notifications.title' },
    { name: 'settings-password', label: 'nav.password' },
  ] },
  { title: 'settings.system', admin: true, sections: [
    { name: 'settings-currencies', label: 'settings.currencies' },
    { name: 'settings-ai', label: 'settings.ai' },
    { name: 'settings-price-warnings', label: 'settings.priceWarnings' },
    { name: 'settings-backup', label: 'settings.backup' },
    { name: 'settings-system', label: 'settings.system' },
    { name: 'settings-audit-logs', label: 'settings.auditLog' },
  ] },
]
const visible = computed(() => groups
  .filter((group) => !group.admin || auth.isAdmin)
  .map((group) => ({ ...group, sections: group.sections.filter((section) => !section.admin || auth.isAdmin) }))
  .filter((group) => group.sections.length > 0))
const active = computed(() => visible.value.find((group) => group.sections.some(({ name }) => name === route.name)))
</script>

<template>
  <section class="monet-workspace monet-stack">
    <h1>{{ t('nav.settings') }}</h1>
    <nav class="monet-tabs" :aria-label="t('nav.settings')">
      <RouterLink
        v-for="group in visible"
        :key="group.title"
        :to="{ name: group.sections[0]!.name }"
        :aria-current="group.title === active?.title ? 'true' : undefined"
        class="monet-button monet-button--quiet"
      >
        {{ t(group.title) }}
      </RouterLink>
    </nav>
    <nav v-if="active && active.sections.length > 1" class="monet-tabs" :aria-label="t(active.title)">
      <RouterLink
        v-for="section in active.sections"
        :key="section.name"
        :to="{ name: section.name }"
        class="monet-button monet-button--quiet"
      >
        {{ t(section.label) }}
      </RouterLink>
    </nav>
    <RouterView :key="route.name" />
  </section>
</template>
