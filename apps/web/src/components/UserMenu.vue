<script setup lang="ts">
import {
  CircleUserRound, Download, LockKeyhole, LogOut, Monitor, Moon, RefreshCw, Settings, Share, SlidersHorizontal, Sun,
} from '@lucide/vue'
import { computed, ref, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import UiDialog from '@/components/ui/UiDialog.vue'
import { usePwa } from '@/composables/usePwa'
import { useThemeMode, type ThemeMode } from '@/composables/useThemeMode'
import { setLocale } from '@/i18n'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{
  signedIn: boolean
  canNavigate: boolean
  showMoney: boolean
  offline: boolean
}>()

const emit = defineEmits<{ logout: [] }>()
const open = defineModel<boolean>({ required: true })

const auth = useAuthStore()
const pwa = usePwa()
const { t, locale } = useI18n()
const { mode: themeMode, apply: applyTheme } = useThemeMode()

const themeOrder: readonly ThemeMode[] = ['system', 'light', 'dark']
const themeIcons: Record<ThemeMode, Component> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
}

const userName = ref('')
const showIosGuide = ref(false)
const installBusy = ref(false)
const checkedInSession = ref(false)

const themeIcon = computed(() => themeIcons[themeMode.value])
const nextThemeMode = computed<ThemeMode>(() => {
  const index = themeOrder.indexOf(themeMode.value)
  return themeOrder[(index + 1) % themeOrder.length]!
})
const initials = computed(() => {
  const name = userName.value.trim()
  if (!name) return ''
  return name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('')
})
const showPasswordLink = computed(() => props.canNavigate && !auth.canUseMoney && !auth.offlineMode)
const checkingUpdate = computed(() => pwa.updateStatus.value === 'checking')
const updateFeedback = computed(() => {
  if (pwa.updateAvailable.value) return t('capture.updateReady')
  if (!checkedInSession.value) return ''
  switch (pwa.updateStatus.value) {
    case 'up-to-date':
      return t('pwa.upToDate')
    case 'offline':
      return t('pwa.updateOffline')
    case 'unsupported':
      return t('pwa.updateUnsupported')
    default:
      return ''
  }
})

watch(() => auth.user?.id, () => {
  userName.value = ''
})

watch(open, async (visible) => {
  if (!visible) {
    showIosGuide.value = false
    checkedInSession.value = false
    return
  }
  const id = auth.user?.id
  if (userName.value || !id || auth.user?.bootstrap || props.offline) return
  try {
    const user = await api<{ email: string; person: { name: string } | null }>('GET', '/auth/me')
    if (auth.user?.id === id) userName.value = user.person?.name ?? user.email
  } catch {
    // The menu remains usable if the profile cannot load.
  }
})

function cycleTheme(): void {
  applyTheme(nextThemeMode.value)
}

function switchLocale(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'sk' || value === 'en') setLocale(value)
}

async function onCheckUpdates(): Promise<void> {
  if (pwa.updateAvailable.value) {
    pwa.applyUpdate()
    return
  }
  checkedInSession.value = true
  await pwa.checkForUpdates()
}

async function onInstallApp(): Promise<void> {
  if (installBusy.value) return
  installBusy.value = true
  try {
    const outcome = await pwa.promptInstall()
    if (outcome === 'accepted') open.value = false
  } finally {
    installBusy.value = false
  }
}

function onLogout(): void {
  open.value = false
  emit('logout')
}
</script>

<template>
  <UiDialog v-model="open" :title="t(signedIn ? 'shell.userMenu' : 'shell.preferences')" placement="profile">
    <template #trigger>
      <button
        type="button"
        class="monet-icon-button monet-button--quiet"
        :aria-label="t(signedIn ? 'shell.userMenu' : 'shell.preferences')"
      >
        <component :is="signedIn ? CircleUserRound : SlidersHorizontal" :size="22" aria-hidden="true" />
      </button>
    </template>
    <div class="profile-menu">
      <div v-if="signedIn && auth.user" class="profile-identity">
        <span v-if="initials" class="profile-avatar" aria-hidden="true">{{ initials }}</span>
        <div class="profile-identity__meta">
          <strong v-if="userName">{{ userName }}</strong>
          <span>{{ t(`roles.${auth.user.role}`) }}</span>
        </div>
      </div>
      <label class="profile-row" for="monet-language">
        <span>{{ t('nav.language') }}</span>
        <select id="monet-language" class="profile-select" :value="locale" @change="switchLocale">
          <option value="sk" lang="sk">Slovenčina</option>
          <option value="en" lang="en">English</option>
        </select>
      </label>
      <div class="profile-row">
        <div class="profile-theme-meta">
          <span>{{ t('nav.theme') }}</span>
          <span class="profile-theme-value">{{ t(`theme.${themeMode}`) }}</span>
        </div>
        <button
          type="button"
          class="monet-icon-button theme-cycle-button"
          :aria-label="`${t('nav.theme')}: ${t(`theme.${themeMode}`)}`"
          :title="`${t(`theme.${themeMode}`)} → ${t(`theme.${nextThemeMode}`)}`"
          @click="cycleTheme"
        >
          <component :is="themeIcon" :size="20" aria-hidden="true" />
        </button>
      </div>
      <div v-if="signedIn" class="profile-links">
        <RouterLink
          v-if="showPasswordLink"
          class="monet-button monet-button--quiet"
          :to="{ name: 'password' }"
          @click="open = false"
        >
          <LockKeyhole :size="18" aria-hidden="true" />{{ t('nav.password') }}
        </RouterLink>
        <RouterLink
          v-if="showMoney"
          class="monet-button monet-button--quiet"
          :to="{ name: 'settings-accounts' }"
          @click="open = false"
        >
          <Settings :size="18" aria-hidden="true" />{{ t('nav.settings') }}
        </RouterLink>
        <button type="button" class="monet-button monet-button--quiet monet-button--danger" @click="onLogout">
          <LogOut :size="18" aria-hidden="true" />{{ t('nav.logout') }}
        </button>
      </div>
      <div class="profile-pwa">
        <button
          v-if="pwa.canInstall.value"
          type="button"
          class="monet-button monet-button--primary profile-pwa__action"
          :aria-busy="installBusy"
          :disabled="installBusy"
          @click="onInstallApp"
        >
          <Download :size="18" aria-hidden="true" />{{ t('pwa.installApp') }}
        </button>
        <template v-else-if="pwa.isIosInstallable.value">
          <button
            type="button"
            class="monet-button monet-button--quiet profile-pwa__action"
            :aria-expanded="showIosGuide"
            @click="showIosGuide = !showIosGuide"
          >
            <Share :size="18" aria-hidden="true" />{{ t('pwa.iosInstallTitle') }}
          </button>
          <p v-if="showIosGuide" class="monet-notice profile-pwa__note" role="status">
            {{ t('pwa.iosInstallSteps') }}
          </p>
        </template>
        <button
          type="button"
          class="monet-button profile-pwa__action"
          :class="pwa.updateAvailable.value ? 'monet-button--primary' : 'monet-button--quiet'"
          :aria-busy="checkingUpdate"
          :disabled="checkingUpdate"
          @click="onCheckUpdates"
        >
          <RefreshCw :size="18" aria-hidden="true" />
          {{ pwa.updateAvailable.value ? t('pwa.updateNow') : t('pwa.checkUpdates') }}
        </button>
        <p v-if="updateFeedback" class="profile-pwa__status" role="status">{{ updateFeedback }}</p>
        <p class="profile-pwa__meta">
          <span>{{ t('pwa.versionLabel', { version: pwa.appVersion, build: pwa.buildId }) }}</span>
          <span v-if="pwa.isStandalone.value"> · {{ t('pwa.installedBadge') }}</span>
        </p>
      </div>
    </div>
  </UiDialog>
</template>

<style scoped>
.profile-menu,
.profile-links,
.profile-pwa {
  display: grid;
  gap: 0.5rem;
}

.profile-menu {
  gap: 0.75rem;
}

.profile-identity {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  border-block-end: 1px solid var(--monet-divider);
  padding-block-end: 0.625rem;
}

.profile-avatar {
  display: inline-flex;
  width: 2.25rem;
  height: 2.25rem;
  flex: none;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--monet-divider);
  background: var(--monet-rail);
  color: var(--monet-text);
  font-size: 0.8125rem;
  font-weight: 700;
}

.profile-identity__meta {
  display: grid;
  min-width: 0;
  overflow-wrap: anywhere;
}

.profile-identity__meta span {
  color: var(--monet-muted);
  font-size: 0.875rem;
}

.profile-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.profile-select {
  min-height: var(--monet-touch);
  appearance: auto;
  border: 1px solid var(--monet-control-border);
  padding: 0 0.5rem;
  background: var(--monet-surface);
  color: var(--monet-text);
}

.profile-select:focus-visible {
  outline: 2px solid var(--monet-focus);
  outline-offset: -2px;
}

.profile-theme-meta {
  display: grid;
  line-height: 1.25;
}

.profile-theme-value {
  color: var(--monet-muted);
  font-size: 0.875rem;
}

.theme-cycle-button {
  flex: none;
  color: var(--monet-accent);
}

.theme-cycle-button:hover:not(:disabled) {
  border-color: var(--monet-accent);
}

.profile-links,
.profile-pwa {
  border-block-start: 1px solid var(--monet-divider);
  padding-block-start: 0.5rem;
}

.profile-links > :is(a, button),
.profile-pwa__action {
  justify-content: start;
  text-align: start;
}

.profile-pwa__note,
.profile-pwa__status {
  font-size: 0.8125rem;
  color: var(--monet-muted);
}

.profile-pwa__meta {
  font-size: 0.75rem;
  color: var(--monet-muted);
  font-variant-numeric: tabular-nums;
}
</style>
