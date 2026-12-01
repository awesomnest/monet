<script setup lang="ts">
import { Bell, BellOff, Send, Trash2 } from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  getNotificationPreferences,
  listPushSubscriptions,
  removePushSubscription,
  sendTestNotification,
  updateNotificationPreferences,
  type NotificationPreferences,
  type PushSubscriptionItem,
} from '@/api/notifications'
import { useNotifications } from '@/composables/useNotifications'
import { usePwa } from '@/composables/usePwa'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/utils/errors'

const props = defineProps<{ standalone?: boolean }>()

const { t } = useI18n()
const auth = useAuthStore()
const pwa = usePwa()
const notifications = useNotifications()

const loading = ref(true)
const saving = ref(false)
const pushBusy = ref(false)
const testBusy = ref(false)
const error = ref('')
const notice = ref('')

const prefs = ref<NotificationPreferences>({
  enabled: false,
  privacyMode: true,
  budgetWarning: true,
  budgetExceeded: true,
  priceAlerts: true,
  leafletDeals: true,
  backupFailures: true,
  receiptInbox: true,
  shoppingAtShop: true,
  quietHoursStart: null,
  quietHoursEnd: null,
})
const subscriptions = ref<PushSubscriptionItem[]>([])

const canUseMoney = computed(() => auth.canUseMoney)
const isAdmin = computed(() => auth.isAdmin)
const needsIosInstall = computed(() => pwa.isIosInstallable.value)

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const [p, subs] = await Promise.all([
      getNotificationPreferences(),
      listPushSubscriptions(),
      notifications.syncPushStatus(),
    ])
    prefs.value = p
    subscriptions.value = subs
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    loading.value = false
  }
}

async function savePreferences(): Promise<void> {
  if (saving.value) return
  error.value = ''
  notice.value = ''
  const quietHoursStart = prefs.value.quietHoursStart?.trim() || null
  const quietHoursEnd = prefs.value.quietHoursEnd?.trim() || null
  if (Boolean(quietHoursStart) !== Boolean(quietHoursEnd)) {
    error.value = t('notifications.quietHoursIncomplete')
    return
  }
  saving.value = true
  try {
    const payload: Partial<NotificationPreferences> = { ...prefs.value, quietHoursStart, quietHoursEnd }
    prefs.value = await updateNotificationPreferences(payload)
    notice.value = t('notifications.saved')
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    saving.value = false
  }
}

async function onEnablePush(): Promise<void> {
  if (pushBusy.value) return
  pushBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const outcome = await notifications.enablePushOnDevice()
    if (outcome === 'enabled') {
      notice.value = t('notifications.pushEnabledNotice')
      await load()
    } else if (outcome === 'denied') {
      error.value = t('notifications.pushDenied')
    } else if (outcome === 'unsupported') {
      error.value = t('notifications.pushUnsupported')
    } else {
      error.value = t('notifications.pushFailed')
    }
  } finally {
    pushBusy.value = false
  }
}

async function onDisablePush(): Promise<void> {
  if (pushBusy.value) return
  pushBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    await notifications.disablePushOnDevice()
    notice.value = t('notifications.pushDisabledNotice')
    subscriptions.value = await listPushSubscriptions()
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    pushBusy.value = false
  }
}

async function onRemoveDevice(id: string): Promise<void> {
  error.value = ''
  try {
    await removePushSubscription(id)
    subscriptions.value = subscriptions.value.filter((s) => s.id !== id)
    await notifications.syncPushStatus()
  } catch (e) {
    error.value = errorText(e, t)
  }
}

async function onSendTest(): Promise<void> {
  if (testBusy.value) return
  testBusy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await sendTestNotification()
    notice.value =
      res.totalSubscriptions > 0
        ? t('notifications.testSent', { sent: res.sent, total: res.totalSubscriptions })
        : t('notifications.testInAppOnly')
    void notifications.refreshUnreadCount(false)
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    testBusy.value = false
  }
}

function clearQuietHours(): void {
  prefs.value.quietHoursStart = null
  prefs.value.quietHoursEnd = null
}

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="monet-stack" :class="{ 'monet-workspace': props.standalone }">
    <h1 v-if="props.standalone">{{ t('notifications.settingsTitle') }}</h1>
    <h2 v-else>{{ t('notifications.settingsTitle') }}</h2>
    <p class="monet-muted">{{ t('notifications.settingsIntro') }}</p>

    <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
    <p v-if="notice" class="monet-notice" role="status">{{ notice }}</p>
    <p v-if="loading" class="monet-muted" role="status">{{ t('common.loading') }}</p>

    <template v-else>
      <div class="monet-panel monet-stack notif-card">
        <h3>{{ t('notifications.deviceHeading') }}</h3>
        <p v-if="needsIosInstall" class="monet-notice monet-notice--warning">
          {{ t('notifications.iosInstallRequired') }}
        </p>
        <p v-else-if="!notifications.pushSupported" class="monet-muted">
          {{ t('notifications.pushUnsupported') }}
        </p>
        <p v-else-if="notifications.pushPermission.value === 'denied'" class="monet-notice monet-notice--warning">
          {{ t('notifications.pushDenied') }}
        </p>
        <div class="monet-actions">
          <button
            v-if="notifications.pushSupported && !notifications.pushSubscribed.value"
            type="button"
            class="monet-button monet-button--primary"
            :aria-busy="pushBusy"
            :disabled="pushBusy || needsIosInstall || notifications.pushPermission.value === 'denied'"
            @click="onEnablePush"
          >
            <Bell :size="18" aria-hidden="true" />{{ t('notifications.enablePush') }}
          </button>
          <button
            v-else-if="notifications.pushSupported && notifications.pushSubscribed.value"
            type="button"
            class="monet-button"
            :aria-busy="pushBusy"
            :disabled="pushBusy"
            @click="onDisablePush"
          >
            <BellOff :size="18" aria-hidden="true" />{{ t('notifications.disablePush') }}
          </button>
          <button
            type="button"
            class="monet-button"
            :aria-busy="testBusy"
            :disabled="testBusy"
            @click="onSendTest"
          >
            <Send :size="16" aria-hidden="true" />{{ t('notifications.sendTest') }}
          </button>
        </div>
      </div>

      <form class="monet-form monet-panel notif-card" @submit.prevent="savePreferences">
        <h3>{{ t('notifications.preferencesHeading') }}</h3>

        <label class="monet-check">
          <input v-model="prefs.enabled" type="checkbox" />
          <span>{{ t('notifications.prefEnabled') }}</span>
        </label>

        <label class="monet-check">
          <input v-model="prefs.privacyMode" type="checkbox" />
          <span>{{ t('notifications.prefPrivacyMode') }}</span>
        </label>

        <fieldset class="notif-fieldset" :disabled="!prefs.enabled">
          <legend>{{ t('notifications.triggersHeading') }}</legend>
          <label v-if="canUseMoney" class="monet-check">
            <input v-model="prefs.budgetWarning" type="checkbox" />
            <span>{{ t('notifications.triggerBudgetWarning') }}</span>
          </label>
          <label v-if="canUseMoney" class="monet-check">
            <input v-model="prefs.budgetExceeded" type="checkbox" />
            <span>{{ t('notifications.triggerBudgetExceeded') }}</span>
          </label>
          <label v-if="canUseMoney" class="monet-check">
            <input v-model="prefs.priceAlerts" type="checkbox" />
            <span>{{ t('notifications.triggerPriceAlerts') }}</span>
          </label>
          <label v-if="canUseMoney" class="monet-check">
            <input v-model="prefs.leafletDeals" type="checkbox" />
            <span>{{ t('notifications.triggerLeafletDeals') }}</span>
          </label>
          <label v-if="canUseMoney" class="monet-check">
            <input v-model="prefs.receiptInbox" type="checkbox" />
            <span>{{ t('notifications.triggerReceiptInbox') }}</span>
          </label>
          <label v-if="isAdmin" class="monet-check">
            <input v-model="prefs.backupFailures" type="checkbox" />
            <span>{{ t('notifications.triggerBackupFailures') }}</span>
          </label>
          <label class="monet-check">
            <input v-model="prefs.shoppingAtShop" type="checkbox" />
            <span>{{ t('notifications.triggerShoppingAtShop') }}</span>
          </label>
        </fieldset>

        <div class="monet-form__grid">
          <label class="monet-control">
            <span>{{ t('notifications.quietStart') }}</span>
            <input v-model="prefs.quietHoursStart" type="time" class="monet-control__input" :disabled="!prefs.enabled" />
          </label>
          <label class="monet-control">
            <span>{{ t('notifications.quietEnd') }}</span>
            <input v-model="prefs.quietHoursEnd" type="time" class="monet-control__input" :disabled="!prefs.enabled" />
          </label>
        </div>

        <div class="monet-form__footer">
          <button
            v-if="prefs.quietHoursStart || prefs.quietHoursEnd"
            type="button"
            class="monet-button monet-button--quiet"
            @click="clearQuietHours"
          >
            {{ t('notifications.clearQuietHours') }}
          </button>
          <button type="submit" class="monet-button monet-button--primary" :aria-busy="saving" :disabled="saving">
            {{ t('common.save') }}
          </button>
        </div>
      </form>

      <div v-if="subscriptions.length" class="monet-panel monet-stack notif-card">
        <h3>{{ t('notifications.devicesHeading') }}</h3>
        <ul class="notif-devices">
          <li v-for="sub in subscriptions" :key="sub.id" class="notif-device">
            <div>
              <strong>{{ sub.deviceLabel || t('notifications.unnamedDevice') }}</strong>
              <p class="monet-muted notif-device__meta">{{ sub.endpointHost }}</p>
            </div>
            <button
              type="button"
              class="monet-icon-button monet-button--quiet"
              :aria-label="t('common.delete')"
              @click="onRemoveDevice(sub.id)"
            >
              <Trash2 :size="18" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </div>
    </template>
  </section>
</template>

<style scoped>
.notif-card {
  border: 1px solid var(--monet-divider);
  padding: 1rem;
  background: var(--monet-surface);
}

.notif-fieldset {
  display: grid;
  gap: 0.25rem;
  border: 1px solid var(--monet-divider);
  padding: 0.75rem;
}

.notif-fieldset legend {
  padding-inline: 0.375rem;
  font-size: 0.875rem;
  font-weight: 700;
}

.notif-devices {
  display: grid;
  gap: 0.5rem;
  padding: 0;
  list-style: none;
}

.notif-device {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  border-block-end: 1px solid var(--monet-divider);
  padding-block-end: 0.5rem;
}

.notif-device:last-child {
  border-block-end: 0;
  padding-block-end: 0;
}

.notif-device__meta {
  font-size: 0.8125rem;
}
</style>
