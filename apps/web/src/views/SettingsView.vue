<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { isFoodServiceEnabled } from '@/api/daliFoodService'
import { useAuthStore } from '@/stores/auth'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const daliAvailability = ref<'checking' | 'enabled' | 'unavailable'>('checking')
type SettingsSection = { name: string; label: string; admin?: boolean }
type SettingsGroup = { title: string; admin?: boolean; sections: SettingsSection[] }

const groups: SettingsGroup[] = [
  { title: 'shell.household', sections: [
    { name: 'settings-accounts', label: 'accounts.title' },
    { name: 'settings-persons', label: 'users.personsTab' },
    { name: 'settings-categories', label: 'categories.title' },
    { name: 'settings-transaction-rules', label: 'transactionRules.title' },
    { name: 'settings-recurring', label: 'recurring.title' },
    { name: 'settings-savings-goals', label: 'savingsGoals.title' },
  ] },
  { title: 'shell.catalogue', sections: [
    { name: 'settings-catalogue', label: 'nav.products' },
  ] },
  { title: 'shell.access', sections: [
    { name: 'settings-users', label: 'users.usersTab', admin: true },
    { name: 'settings-notifications', label: 'notifications.title' },
    { name: 'settings-password', label: 'nav.password' },
  ] },
  { title: 'settings.systemGroup', admin: true, sections: [
    { name: 'settings-currencies', label: 'settings.currencies' },
    { name: 'settings-ai', label: 'settings.ai' },
    { name: 'settings-price-warnings', label: 'settings.priceWarnings' },
    { name: 'settings-backup', label: 'settings.backup' },
    { name: 'settings-system', label: 'settings.system' },
    { name: 'settings-audit-logs', label: 'settings.auditLog' },
    { name: 'settings-dali', label: 'dali.title' },
  ] },
]
const visible = computed(() => groups
  .filter((group) => !group.admin || auth.isAdmin)
  .map((group) => ({ ...group, sections: group.sections.filter((section) =>
    (!section.admin || auth.isAdmin) &&
    (section.name !== 'settings-dali' || daliAvailability.value === 'enabled')) }))
  .filter((group) => group.sections.length > 0))
const active = computed(() => visible.value.find((group) => group.sections.some(({ name }) => name === route.name)))

watch([() => auth.user?.id, () => auth.isAdmin, () => auth.offlineMode], async ([id, isAdmin, offline], _, onCleanup) => {
  if (!id || !isAdmin || offline) {
    daliAvailability.value = 'unavailable'
    return
  }
  daliAvailability.value = 'checking'
  let current = true
  onCleanup(() => { current = false })
  try {
    const enabled = await isFoodServiceEnabled()
    if (current) daliAvailability.value = enabled ? 'enabled' : 'unavailable'
  } catch {
    if (current) daliAvailability.value = 'unavailable'
  }
}, { immediate: true })

watch([() => route.name, daliAvailability], ([name, availability]) => {
  if (name === 'settings-dali' && availability === 'unavailable') {
    void router.replace({ name: 'settings-system' })
  }
}, { immediate: true })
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
    <RouterView
      v-if="route.name !== 'settings-dali' || (auth.isAdmin && daliAvailability === 'enabled')"
      :key="route.name"
    />
  </section>
</template>
