<script setup lang="ts">
import {
  ArrowRightLeft, CalendarDays, ChartColumn, CloudOff, Ellipsis, Inbox, Layers, LayoutDashboard,
  RefreshCw, Search, Settings, ShieldCheck, ShoppingCart, Sparkles, Tags,
} from '@lucide/vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import CaptureAction from '@/components/CaptureAction.vue'
import CommandSearchDialog from '@/components/CommandSearchDialog.vue'
import NotificationBell from '@/components/NotificationBell.vue'
import ShellLink from '@/components/ShellLink.vue'
import UserMenu from '@/components/UserMenu.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import { resetNotificationsState, useNotifications } from '@/composables/useNotifications'
import { usePwa } from '@/composables/usePwa'
import { useAuthStore } from '@/stores/auth'
import { useOutboxStore } from '@/stores/outbox'
import { inboxRevision } from '@/utils/inboxUpdates'

const auth = useAuthStore()
const outbox = useOutboxStore()
const pwa = usePwa()
const notifications = useNotifications()
const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const userMenu = ref(false)
const logoutConfirm = ref(false)
const searchOpen = ref(false)
const more = ref(false)
const count = ref(0)
const browserOnline = ref(typeof navigator === 'undefined' ? true : navigator.onLine)
let countRequest = 0
let timer: ReturnType<typeof setInterval> | undefined
let notificationTimer: ReturnType<typeof setInterval> | undefined

const signedIn = computed(() => Boolean(auth.user) && route.name !== 'login')
const isOffline = computed(() => auth.offlineMode || !browserOnline.value)
const canNavigate = computed(() => signedIn.value && !auth.user?.bootstrap && !auth.user?.mustChangePassword)
const showMoney = computed(() => canNavigate.value && auth.canUseMoney && !auth.offlineMode)
const showNotifications = computed(() => canNavigate.value && !isOffline.value)
const settingsActive = computed(() => route.path.startsWith('/settings') || route.name === 'product-prices')
const canCapture = computed(() => canNavigate.value && !auth.offlineMode && !route.path.startsWith('/settings') && route.name !== 'password')
const showShellBanners = computed(() =>
  pwa.showUpdateBanner.value || (signedIn.value && (isOffline.value || outbox.pendingCount > 0)),
)
const navigation = [
  { name: 'home', label: 'nav.dashboard', icon: LayoutDashboard },
  { name: 'transactions', label: 'nav.transactions', icon: ArrowRightLeft },
  { name: 'budgets', label: 'nav.budgets', icon: Layers },
  { name: 'reports', label: 'nav.reports', icon: ChartColumn },
  { name: 'mapping', label: 'nav.mapping', icon: Sparkles },
  { name: 'shopping', label: 'nav.shopping', icon: ShoppingCart },
  { name: 'events', label: 'nav.events', icon: CalendarDays },
  { name: 'tags', label: 'nav.tags', icon: Tags },
  { name: 'warranties', label: 'warranties.title', icon: ShieldCheck },
]
const dockNavigation = navigation.slice(0, 4)
const moreNavigation = navigation.slice(4)
const activePage = computed(() => {
  if (route.name === 'receipt' || route.name === 'receipt-batch' || route.name === 'receipts') return 'transactions'
  return route.name
})

async function refreshInbox(): Promise<void> {
  if (!showMoney.value || document.hidden || isOffline.value) return
  const request = ++countRequest
  try {
    const data = await api<{ total: number }>('GET', '/inbox/count')
    if (request === countRequest) count.value = data.total
  } catch {
    if (request === countRequest) count.value = 0
  }
}

function refreshNotificationCount(): void {
  if (!showNotifications.value || document.hidden) return
  void notifications.refreshUnreadCount(true)
}

async function handleConnectivity(): Promise<void> {
  browserOnline.value = typeof navigator === 'undefined' ? true : navigator.onLine
  if (!browserOnline.value || !auth.user) return
  if (auth.offlineMode) {
    const status = await auth.reconnect()
    if (status === 'unauthenticated') {
      await router.push({ name: 'login' })
      return
    }
    if (status !== 'ok') return
  }
  await outbox.flush()
  void refreshInbox()
  refreshNotificationCount()
}

function onOnline(): void {
  void handleConnectivity()
}

function onOffline(): void {
  browserOnline.value = false
}

function onVisibilityChange(): void {
  if (!document.hidden) void handleConnectivity()
}

function applyAppUpdate(): void {
  pwa.applyUpdate()
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && showMoney.value) {
    event.preventDefault()
    searchOpen.value = !searchOpen.value
  }
}

onMounted(() => {
  window.addEventListener('online', onOnline)
  window.addEventListener('offline', onOffline)
  window.addEventListener('keydown', onGlobalKeydown)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

watch(() => auth.user?.id, async (id) => {
  await outbox.load(id ?? null)
  if (id && !auth.offlineMode && browserOnline.value) {
    void outbox.flush()
  }
}, { immediate: true })

watch([showMoney, () => auth.user?.id], () => {
  clearInterval(timer)
  countRequest++
  count.value = 0
  if (showMoney.value) {
    void refreshInbox()
    timer = setInterval(() => void refreshInbox(), 60_000)
  }
}, { immediate: true })

watch([showNotifications, () => auth.user?.id], ([visible, userId], previous) => {
  clearInterval(notificationTimer)
  // A different user (or a logout) must never see the previous user's counter or feed.
  if (previous && previous[1] !== userId) resetNotificationsState()
  if (visible) {
    refreshNotificationCount()
    notificationTimer = setInterval(refreshNotificationCount, 60_000)
  }
}, { immediate: true })

watch([showMoney, count, () => notifications.unreadCount.value, showNotifications], ([visible, total, unread, notify]) => {
  void pwa.syncAppBadge((visible ? total : 0) + (notify ? unread : 0))
}, { immediate: true })

watch([inboxRevision, () => route.name], () => void refreshInbox())
onUnmounted(() => {
  clearInterval(timer)
  clearInterval(notificationTimer)
  window.removeEventListener('online', onOnline)
  window.removeEventListener('offline', onOffline)
  window.removeEventListener('keydown', onGlobalKeydown)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})

watch(() => route.path, () => {
  more.value = false
  userMenu.value = false
})

async function performLogout(clearPending = false): Promise<void> {
  userMenu.value = false
  logoutConfirm.value = false
  if (clearPending) await outbox.clearCurrentUser()
  // A shared phone must not keep receiving the previous user's pushes; this never blocks logout.
  await notifications.unsubscribePushOnLogout()
  void pwa.syncAppBadge(0)
  await auth.logout().catch(() => undefined) // The store clears the local session even if the service is unreachable.
  await router.push({ name: 'login' })
}

function requestLogout(): void {
  userMenu.value = false
  if (outbox.pendingCount > 0) {
    logoutConfirm.value = true
    return
  }
  void performLogout(false)
}
</script>

<template>
  <div class="app-shell" :class="{ 'app-shell--money': showMoney, 'app-shell--capture': canCapture }">
    <a class="skip-link" href="#main-content">{{ t('shell.skipToContent') }}</a>

    <aside v-if="showMoney" class="desktop-rail">
      <span class="shell-brand">{{ t('app.name') }}</span>
      <nav class="rail-navigation" :aria-label="t('nav.menu')">
        <ShellLink v-for="item in navigation" :key="item.name" class="shell-link" :to="{ name: item.name }"
          :selected="activePage === item.name">
          <component :is="item.icon" :size="20" aria-hidden="true" />{{ t(item.label) }}
        </ShellLink>
        <ShellLink class="shell-link rail-settings" :to="{ name: 'settings-accounts' }" :selected="settingsActive">
          <Settings :size="20" aria-hidden="true" />{{ t('nav.settings') }}
        </ShellLink>
      </nav>
    </aside>

    <div class="shell-body">
      <header class="shell-header">
        <span class="shell-brand header-brand">{{ t('app.name') }}</span>
        <div class="header-actions">
          <RouterLink
            v-if="canNavigate && !auth.canUseMoney && !auth.offlineMode"
            class="monet-button monet-button--quiet"
            :to="{ name: route.name === 'shopping' ? 'upload' : 'shopping' }"
          >
            {{ t(route.name === 'shopping' ? 'nav.upload' : 'nav.shopping') }}
          </RouterLink>
          <RouterLink
            v-if="canNavigate && !auth.canUseMoney && !auth.offlineMode && route.name !== 'pocket-money'"
            class="monet-button monet-button--quiet"
            :to="{ name: 'pocket-money' }"
          >
            {{ t('pocketMoney.title') }}
          </RouterLink>
          <button
            v-if="showMoney"
            type="button"
            class="monet-icon-button monet-button--quiet"
            :aria-label="t('search.title')"
            @click="searchOpen = true"
          >
            <Search :size="20" aria-hidden="true" />
          </button>
          <RouterLink v-if="showMoney" class="monet-icon-button monet-button--quiet inbox-link" :to="{ name: 'inbox' }"
            :aria-label="count ? `${t('nav.inbox')}, ${t('inbox.openCount', count)}` : t('nav.inbox')">
            <Inbox :size="22" aria-hidden="true" />
            <span v-if="count" class="inbox-count" aria-hidden="true">{{ count > 99 ? '99+' : count }}</span>
          </RouterLink>
          <CommandSearchDialog v-if="showMoney" v-model="searchOpen" />
          <NotificationBell v-if="showNotifications" :offline="isOffline" />
          <UserMenu
            v-model="userMenu"
            :signed-in="signedIn"
            :can-navigate="canNavigate"
            :show-money="showMoney"
            :offline="isOffline"
            @logout="requestLogout"
          />
        </div>
      </header>

      <div v-if="showShellBanners" class="shell-banners">
        <div v-if="signedIn && isOffline" class="monet-notice monet-notice--warning shell-banner" role="status">
          <span class="shell-banner__text">
            <CloudOff :size="16" aria-hidden="true" />
            {{ t('capture.offlineBanner') }}
            <template v-if="outbox.pendingCount > 0">
              · {{ t('capture.pendingSummary', { count: outbox.pendingCount }, outbox.pendingCount) }}
            </template>
          </span>
        </div>
        <div v-else-if="signedIn && outbox.pendingCount > 0" class="monet-notice monet-notice--warning shell-banner" role="status">
          <span class="shell-banner__text">
            {{
              outbox.syncing
                ? t('capture.syncingSummary', { count: outbox.pendingCount }, outbox.pendingCount)
                : t('capture.pendingSummary', { count: outbox.pendingCount }, outbox.pendingCount)
            }}
          </span>
          <div class="shell-banner__actions">
            <button v-if="!outbox.syncing" type="button" class="monet-button" @click="handleConnectivity">
              <RefreshCw :size="15" aria-hidden="true" />{{ t('capture.syncNow') }}
            </button>
            <RouterLink v-if="route.name !== 'upload'" class="monet-button monet-button--quiet" :to="{ name: 'upload' }">
              {{ t('receipts.upload.queue') }}
            </RouterLink>
          </div>
        </div>
        <div v-if="pwa.showUpdateBanner.value" class="monet-notice shell-banner" role="status">
          <span class="shell-banner__text">{{ t('capture.updateReady') }}</span>
          <div class="shell-banner__actions">
            <button type="button" class="monet-button monet-button--primary" @click="applyAppUpdate">
              {{ t('pwa.updateNow') }}
            </button>
            <button type="button" class="monet-button monet-button--quiet" @click="pwa.dismissUpdate()">
              {{ t('pwa.later') }}
            </button>
          </div>
        </div>
      </div>

      <main id="main-content" class="shell-main" tabindex="-1">
        <div class="route-content">
          <RouterView />
        </div>
      </main>
    </div>

    <UiDialog v-model="logoutConfirm" :title="t('capture.logoutPendingTitle')" placement="editor">
      <div class="monet-stack">
        <p>{{ t('capture.logoutPendingBody', { count: outbox.pendingCount }, outbox.pendingCount) }}</p>
        <div class="monet-actions">
          <button type="button" class="monet-button monet-button--primary" @click="logoutConfirm = false">
            {{ t('common.cancel') }}
          </button>
          <button type="button" class="monet-button" @click="performLogout(true)">
            {{ t('capture.logoutPendingConfirm') }}
          </button>
        </div>
      </div>
    </UiDialog>

    <nav v-if="showMoney" class="phone-dock" :aria-label="t('nav.menu')">
      <ShellLink v-for="item in dockNavigation" :key="item.name" class="shell-link" :to="{ name: item.name }"
        :selected="activePage === item.name">
        <component :is="item.icon" :size="20" aria-hidden="true" />{{ t(item.label) }}
      </ShellLink>
      <UiDialog v-model="more" :title="t('shell.more')" placement="dock">
        <template #trigger>
          <button type="button" class="shell-link" :class="{ 'shell-link--active': moreNavigation.some(({ name }) => name === activePage) }">
            <Ellipsis :size="20" aria-hidden="true" />{{ t('shell.more') }}
          </button>
        </template>
        <div class="more-links">
          <ShellLink v-for="item in moreNavigation" :key="item.name" class="shell-link" :to="{ name: item.name }"
            :selected="activePage === item.name" @click="more = false">
            <component :is="item.icon" :size="20" aria-hidden="true" />{{ t(item.label) }}
          </ShellLink>
        </div>
      </UiDialog>
    </nav>

    <CaptureAction v-if="canCapture" />
  </div>
</template>

<style scoped>
.app-shell {
  --shell-gutter: 24px;
  display: grid;
  min-height: 100dvh;
  grid-template-columns: minmax(0, 1fr);
  background: var(--monet-canvas);
}

.app-shell--money {
  grid-template-columns: 12rem minmax(0, 1fr);
}

.shell-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.skip-link {
  position: fixed;
  z-index: 10;
  inset: 0 auto auto 0;
  padding: 0.75rem;
  transform: translateY(-100%);
  background: var(--monet-signal);
  color: var(--monet-on-signal);
}

.skip-link:focus {
  transform: none;
}

.desktop-rail,
.shell-header,
.phone-dock {
  color: var(--monet-text);
  font: 1rem/1.35 var(--monet-font);
}

.desktop-rail {
  position: sticky;
  top: 0;
  display: flex;
  height: 100dvh;
  flex-direction: column;
  overflow: auto;
  border-inline-end: 1px solid var(--monet-divider);
  padding: max(24px, env(safe-area-inset-top)) 0 max(16px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  background: var(--monet-rail);
}

.shell-brand {
  font-size: 1.35rem;
  font-weight: 800;
  letter-spacing: -0.04em;
}

.desktop-rail .shell-brand {
  padding-inline: 12px;
  font-size: 1.75rem;
}

.rail-navigation {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  margin-block-start: 2rem;
}

.shell-link {
  display: flex;
  min-height: var(--monet-touch);
  align-items: center;
  gap: 0.625rem;
  border-inline-start: 3px solid transparent;
  padding: 0.5rem 0.625rem;
  color: var(--monet-text);
  font-size: 0.875rem;
  font-weight: 650;
  text-align: start;
  text-decoration: none;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.shell-link > svg {
  flex: none;
}

.shell-link:hover,
.shell-link[aria-current],
.shell-link--active,
.inbox-link[aria-current] {
  background: var(--monet-selection);
}

.shell-link[aria-current],
.shell-link--active {
  border-color: var(--monet-accent);
  color: var(--monet-accent);
}

.shell-link:focus-visible {
  outline: 2px solid var(--monet-focus);
  outline-offset: -3px;
}

.rail-settings {
  margin-block-start: auto;
  border-block-start: 1px solid var(--monet-divider);
}

.shell-header {
  position: sticky;
  z-index: 4;
  top: 0;
  display: flex;
  min-height: calc(56px + env(safe-area-inset-top));
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  border-block-end: 1px solid var(--monet-divider);
  padding: env(safe-area-inset-top) max(var(--shell-gutter), env(safe-area-inset-right)) 0 max(var(--shell-gutter), env(safe-area-inset-left));
  background: var(--monet-canvas);
}

.app-shell--money .header-brand {
  display: none;
}

.header-actions {
  display: flex;
  gap: 0.375rem;
  margin-inline-start: auto;
}

.inbox-link {
  position: relative;
}

.inbox-count {
  position: absolute;
  inset: 0 0 auto auto;
  min-width: 17px;
  padding: 1px 3px;
  background: var(--monet-signal);
  color: var(--monet-on-signal);
  font-size: 0.6875rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
  text-align: center;
}

.shell-banners {
  display: grid;
  gap: 0.5rem;
  width: 100%;
  max-width: 1100px;
  margin-inline: auto;
  padding: 0.75rem max(var(--shell-gutter), env(safe-area-inset-right)) 0 max(var(--shell-gutter), env(safe-area-inset-left));
}

.shell-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1rem;
}

.shell-banner__text {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.shell-banner__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.shell-main {
  min-width: 0;
  scroll-margin-block-start: calc(56px + env(safe-area-inset-top));
}

.route-content {
  width: 100%;
  max-width: 1100px;
  margin-inline: auto;
  padding: var(--shell-gutter) max(var(--shell-gutter), env(safe-area-inset-right)) var(--shell-gutter) max(var(--shell-gutter), env(safe-area-inset-left));
}

.app-shell--capture .route-content {
  padding-inline-end: calc(max(var(--shell-gutter), env(safe-area-inset-right)) + var(--monet-quick-add) + 16px);
  padding-block-end: calc(var(--shell-gutter) + var(--monet-quick-add) + env(safe-area-inset-bottom) + 16px);
}

.phone-dock {
  display: none;
}

.more-links {
  display: grid;
  gap: 0.5rem;
}

@media (max-width: 959px) {
  .app-shell {
    --shell-gutter: 16px;
    grid-template-columns: minmax(0, 1fr);
  }

  .app-shell--money {
    --shell-dock: var(--monet-dock);
  }

  .desktop-rail {
    display: none;
  }

  .app-shell--money .header-brand {
    display: inline;
  }

  .route-content,
  .app-shell--capture .route-content {
    padding-inline-end: max(var(--shell-gutter), env(safe-area-inset-right));
    padding-block-end: calc(var(--shell-gutter) + var(--shell-dock, 0px) + env(safe-area-inset-bottom));
  }

  .app-shell--capture .route-content {
    padding-block-end: calc(var(--shell-gutter) + var(--shell-dock, 0px) + var(--monet-quick-add) + env(safe-area-inset-bottom) + 16px);
  }

  .phone-dock {
    position: fixed;
    z-index: 4;
    inset: auto 0 0;
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    height: calc(var(--monet-dock) + env(safe-area-inset-bottom));
    padding-inline: env(safe-area-inset-left) env(safe-area-inset-right);
    padding-block-end: env(safe-area-inset-bottom);
    background: var(--monet-rail);
    box-shadow: 0 -1px var(--monet-divider);
  }

  .phone-dock .shell-link {
    flex-direction: column;
    justify-content: center;
    gap: 4px;
    border-inline: 0;
    border-block-start: 3px solid transparent;
    padding: 2px 1px;
    font-size: 0.6875rem;
    line-height: 1.15;
    text-align: center;
  }

  .phone-dock .shell-link[aria-current],
  .phone-dock .shell-link--active {
    border-color: var(--monet-accent);
  }
}
</style>
