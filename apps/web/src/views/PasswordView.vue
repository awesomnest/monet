<script setup lang="ts">
import { ArrowLeft } from '@lucide/vue'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import AuthPanel from '@/components/AuthPanel.vue'
import UiTextField from '@/components/ui/UiTextField.vue'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/utils/errors'

const props = defineProps<{ embedded?: boolean }>()
const auth = useAuthStore()
const router = useRouter()
const { t } = useI18n()

const current = ref('')
const next = ref('')
const repeat = ref('')
const busy = ref(false)
const error = ref('')

const forced = computed(() => auth.user?.mustChangePassword === true)
const showBackToUpload = computed(() => !props.embedded && !forced.value && auth.user?.role === 'CHILD')
const nextError = computed(() => (next.value && next.value.length < 12 ? t('password.tooShort') : ''))
const repeatError = computed(() => (repeat.value && repeat.value !== next.value ? t('password.mismatch') : ''))
const valid = computed(() => current.value && next.value.length >= 12 && next.value === repeat.value)

async function submit(): Promise<void> {
  if (busy.value || !valid.value) return
  error.value = ''
  busy.value = true
  try {
    await auth.changePassword(current.value, next.value)
    await router.push({ name: 'login' })
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section v-if="embedded" class="monet-panel monet-stack password-panel">
    <h2>{{ t('password.title') }}</h2>
    <p v-if="forced" class="monet-notice">{{ t('password.forced') }}</p>
    <form class="monet-form" :aria-busy="busy" @submit.prevent="submit">
      <UiTextField v-model="current" :label="t('password.current')" type="password" name="current-password" autocomplete="current-password" />
      <UiTextField v-model="next" :label="t('password.next')" :error="nextError" type="password" name="new-password" autocomplete="new-password" />
      <UiTextField v-model="repeat" :label="t('password.repeat')" :error="repeatError" type="password" name="repeat-password" autocomplete="new-password" />
      <p v-if="error" class="monet-notice monet-notice--error" role="alert">{{ error }}</p>
      <div class="monet-actions">
        <button type="submit" class="monet-button monet-button--primary" :aria-busy="busy" :disabled="busy || !valid">
          {{ t('common.save') }}
        </button>
      </div>
    </form>
  </section>

  <AuthPanel v-else :title="t('password.title')">
    <RouterLink v-if="showBackToUpload" class="monet-button monet-button--quiet password-back" :to="{ name: 'upload' }">
      <ArrowLeft :size="16" aria-hidden="true" />{{ t('shell.backToUpload') }}
    </RouterLink>
    <p v-if="forced" class="auth-note">{{ t('password.forced') }}</p>
    <form :aria-busy="busy" @submit.prevent="submit">
      <UiTextField v-model="current" :label="t('password.current')" type="password" name="current-password" autocomplete="current-password" />
      <UiTextField v-model="next" :label="t('password.next')" :error="nextError" type="password" name="new-password" autocomplete="new-password" />
      <UiTextField v-model="repeat" :label="t('password.repeat')" :error="repeatError" type="password" name="repeat-password" autocomplete="new-password" />
      <p v-if="error" class="auth-note auth-note--error" role="alert">{{ error }}</p>
      <button type="submit" class="monet-button monet-button--primary" :aria-busy="busy" :disabled="busy || !valid">
        {{ t('common.save') }}
      </button>
    </form>
  </AuthPanel>
</template>

<style scoped>
.password-panel {
  max-width: 28rem;
}

.password-back {
  justify-self: start;
}
</style>
