import { createI18n } from 'vue-i18n'
import en from '../locales/en'
import zh from '../locales/zh'

export type Locale = 'en' | 'zh'

const KEY = 'relvia.locale'
const listeners = new Set<() => void>()

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch {
    // storage unavailable — keep the in-memory locale
  }
}

function initial(): Locale {
  const saved = readStorage(KEY)
  if (saved === 'en' || saved === 'zh') return saved
  const lang = typeof navigator !== 'undefined' ? navigator.language : ''
  return lang.startsWith('zh') ? 'zh' : 'en'
}

export const i18n = createI18n({
  legacy: false,
  locale: initial(),
  fallbackLocale: 'en',
  messages: { en, zh },
})

export function currentLocale(): Locale {
  return i18n.global.locale.value === 'zh' ? 'zh' : 'en'
}

export function onLocaleChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Applies a locale from hydration or restore without notifying persistence listeners. */
export function applyLocale(locale: Locale): void {
  i18n.global.locale.value = locale
  writeStorage(KEY, locale)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'
  }
}

export function setLocale(locale: Locale): void {
  applyLocale(locale)
  for (const listener of listeners) listener()
}
