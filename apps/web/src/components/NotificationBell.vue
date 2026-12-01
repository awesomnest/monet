<script setup lang="ts">
import { Bell, CheckCheck, Settings } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { NotificationFeedItem } from '@/api/notifications'
import UiDialog from '@/components/ui/UiDialog.vue'
import { useNotifications } from '@/composables/useNotifications'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{
  offline: boolean
}>()

const open = ref(false)
const router = useRouter()
const auth = useAuthStore()
const notifications = useNotifications()
const { t } = useI18n()

const settingsRoute = computed(() =>
  auth.canUseMoney ? { name: 'settings-notifications' } : { name: 'notifications' },
)

const unread = computed(() => notifications.unreadCount.value)

watch(open, (visible) => {
  if (visible && !props.offline) {
    void notifications.refreshNotifications(30)
  }
})

async function openItem(item: NotificationFeedItem): Promise<void> {
  open.value = false
  if (!item.readAt) {
    void notifications.markRead(item.id)
  }
  const target = item.url.startsWith('/') && !item.url.startsWith('//') ? item.url : '/'
  await router.push(target)
}

async function onMarkAllRead(): Promise<void> {
  await notifications.markAllRead()
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso.slice(0, 16)
  }
}
</script>

<template>
  <UiDialog v-model="open" :title="t('notifications.title')" placement="profile">
    <template #trigger>
      <button
        type="button"
        class="monet-icon-button monet-button--quiet notif-trigger"
        :aria-label="unread ? `${t('notifications.title')}, ${t('notifications.unreadCount', { count: unread }, unread)}` : t('notifications.title')"
      >
        <Bell :size="22" aria-hidden="true" />
        <span v-if="unread" class="notif-badge" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span>
      </button>
    </template>

    <div class="notif-drawer monet-stack">
      <div class="notif-drawer__toolbar">
        <button
          v-if="unread > 0"
          type="button"
          class="monet-button monet-button--quiet"
          @click="onMarkAllRead"
        >
          <CheckCheck :size="16" aria-hidden="true" />{{ t('notifications.markAllRead') }}
        </button>
        <RouterLink
          class="monet-button monet-button--quiet notif-settings-link"
          :to="settingsRoute"
          @click="open = false"
        >
          <Settings :size="16" aria-hidden="true" />{{ t('notifications.settingsLink') }}
        </RouterLink>
      </div>

      <p v-if="notifications.loading.value" class="monet-muted" role="status">{{ t('common.loading') }}</p>
      <p v-else-if="!notifications.items.value.length" class="monet-muted">{{ t('notifications.empty') }}</p>
      <ul v-else class="notif-list">
        <li
          v-for="item in notifications.items.value"
          :key="item.id"
          class="notif-item"
          :class="{ 'notif-item--unread': !item.readAt }"
        >
          <button type="button" class="notif-item__button" @click="openItem(item)">
            <strong class="notif-item__title">{{ item.title }}</strong>
            <span class="notif-item__body">{{ item.body }}</span>
            <time class="notif-item__time" :datetime="item.createdAt">{{ formatTime(item.createdAt) }}</time>
          </button>
        </li>
      </ul>
    </div>
  </UiDialog>
</template>

<style scoped>
.notif-trigger {
  position: relative;
}

.notif-badge {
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

.notif-drawer__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  border-block-end: 1px solid var(--monet-divider);
  padding-block-end: 0.5rem;
}

.notif-settings-link {
  margin-inline-start: auto;
}

.notif-list {
  display: grid;
  gap: 0.375rem;
  padding: 0;
  list-style: none;
}

.notif-item {
  border: 1px solid var(--monet-divider);
  background: var(--monet-surface);
}

.notif-item--unread {
  border-inline-start: 3px solid var(--monet-signal);
}

.notif-item__button {
  display: grid;
  width: 100%;
  gap: 0.125rem;
  padding: 0.5rem 0.625rem;
  text-align: start;
}

.notif-item__button:hover {
  background: var(--monet-selection);
}

.notif-item__title {
  font-size: 0.875rem;
  line-height: 1.25;
}

.notif-item__body {
  color: var(--monet-muted);
  font-size: 0.8125rem;
  line-height: 1.35;
}

.notif-item__time {
  color: var(--monet-muted);
  font-size: 0.75rem;
}
</style>
