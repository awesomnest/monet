import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './styles/theme.css'
import './styles/controls.css'

import App from './App.vue'
import { initPwa } from './composables/usePwa'
import { i18n } from './i18n'
import router from './router'
import { dismissBootSplash } from './utils/bootSplash'

// An open tab can still reference a hashed module from the previous build.
if (import.meta.env.PROD) {
  window.addEventListener('vite:preloadError', (event) => {
    if (!navigator.onLine) return
    try {
      const key = 'monet.recoveredShell'
      if (sessionStorage.getItem(key) === import.meta.url) return
      sessionStorage.setItem(key, import.meta.url)
    } catch {
      return
    }
    event.preventDefault()
    window.location.reload()
  })
}

const app = createApp(App)

app.use(createPinia())
app.use(i18n)
app.use(router)

document.documentElement.lang = i18n.global.locale.value

// Hard fallback so a stalled network call on cold launch can never keep the splash stuck on screen.
const splashFallback = setTimeout(dismissBootSplash, 8_000)

app.mount('#app')

void router.isReady().finally(() => {
  clearTimeout(splashFallback)
  dismissBootSplash()
})

// Controlled Service Worker registration, update checks, and install prompt handling.
initPwa()
