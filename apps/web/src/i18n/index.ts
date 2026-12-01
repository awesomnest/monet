import { createI18n } from 'vue-i18n'
import sk from './sk'
import en from './en'

export type Locale = 'sk' | 'en'
const STORAGE_KEY = 'monet.locale'

export function initialLocale(): Locale {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null
  return saved === 'en' || saved === 'sk' ? saved : 'sk'
}

export const i18n = createI18n({
  legacy: false,
  locale: initialLocale() as string,
  fallbackLocale: 'en',
  messages: { sk, en },
})

export function setLocale(locale: Locale): void {
  i18n.global.locale.value = locale
  localStorage.setItem(STORAGE_KEY, locale)
  document.documentElement.lang = locale
}
