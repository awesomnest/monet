<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { api } from '@/api/client'
import AuthPanel from '@/components/AuthPanel.vue'
import UiTextField from '@/components/ui/UiTextField.vue'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/utils/errors'

const auth = useAuthStore()
const router = useRouter()
const { t } = useI18n()

const email = ref('')
const password = ref('')
const repeat = ref('')
const busy = ref(false)
const error = ref('')

const passwordError = computed(() => (password.value && password.value.length < 12 ? t('bootstrap.tooShort') : ''))
const repeatError = computed(() => (repeat.value && repeat.value !== password.value ? t('bootstrap.mismatch') : ''))
const valid = computed(() => email.value.includes('@') && password.value.length >= 12 && password.value === repeat.value)

async function submit(): Promise<void> {
  if (busy.value || !valid.value) return
  error.value = ''
  busy.value = true
  try {
    await api('POST', '/users', { email: email.value.trim(), password: password.value, role: 'ADMIN', mustChangePassword: false })
    // Clear the bootstrap session — the new user signs in normally.
    auth.clear()
    await router.push({ name: 'login', query: { created: '1' } })
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AuthPanel :title="t('bootstrap.title')">
    <p class="auth-note">{{ t('bootstrap.intro') }}</p>
    <form :aria-busy="busy" @submit.prevent="submit">
      <UiTextField v-model="email" :label="t('bootstrap.email')" type="email" name="email" autocomplete="email" autofocus />
      <UiTextField v-model="password" :label="t('bootstrap.password')" :error="passwordError" type="password" name="password" autocomplete="new-password" />
      <UiTextField v-model="repeat" :label="t('bootstrap.repeat')" :error="repeatError" type="password" name="repeat-password" autocomplete="new-password" />
      <p v-if="error" class="auth-note auth-note--error" role="alert">{{ error }}</p>
      <button type="submit" class="monet-button monet-button--primary" :aria-busy="busy" :disabled="busy || !valid">
        {{ t('bootstrap.submit') }}
      </button>
    </form>
  </AuthPanel>
</template>
