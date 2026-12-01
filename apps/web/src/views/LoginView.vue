<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import AuthPanel from '@/components/AuthPanel.vue'
import UiTextField from '@/components/ui/UiTextField.vue'
import { useAuthStore } from '@/stores/auth'
import { errorText } from '@/utils/errors'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const { t } = useI18n()

const email = ref('')
const credential = ref('')
const busy = ref(false)
const error = ref('')

/** True when redirected back after the bootstrap account-creation flow. */
const created = route.query.created === '1'

async function submit(): Promise<void> {
  if (busy.value || !email.value.trim() || !credential.value) return
  error.value = ''
  busy.value = true
  try {
    await auth.login(email.value.trim(), credential.value)
    credential.value = ''
    // Bootstrap sessions are caught by the router guard and sent to /bootstrap automatically.
    await router.push(route.query.upload === '1' ? {
      name: 'upload',
      query: { capture: route.query.capture, camera: route.query.camera, shared: route.query.shared },
    } : { name: 'home' })
  } catch (e) {
    error.value = errorText(e, t)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AuthPanel :title="t('login.title')">
    <p v-if="created" class="auth-note auth-note--success" role="status">{{ t('bootstrap.done') }}</p>
    <form :aria-busy="busy" @submit.prevent="submit">
      <UiTextField v-model="email" :label="t('login.email')" type="email" name="email" autocomplete="username" autofocus />
      <UiTextField v-model="credential" :label="t('login.credential')" type="password" name="password" autocomplete="current-password" />
      <p v-if="error" class="auth-note auth-note--error" role="alert">{{ error }}</p>
      <button type="submit" class="monet-button monet-button--primary" :aria-busy="busy" :disabled="busy || !email.trim() || !credential">
        {{ t('login.submit') }}
      </button>
    </form>
  </AuthPanel>
</template>
