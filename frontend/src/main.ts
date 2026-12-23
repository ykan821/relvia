import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { i18n } from './lib/i18n'
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-sc'
import '@fontsource-variable/jetbrains-mono'
import './style.css'

// Wails runtime bridge (desktop): served by the shell's asset server, it
// defines window._wails before the app makes any rpc call. Browser/dev
// mode resolves it to an empty stub (vite.config.ts alias) or 404s at
// runtime — either way the catch discards it and the bridge stays
// undefined; build externalizes it in vite.config.ts.
//
// @ts-expect-error resolved by the desktop shell at runtime, not at build time.
await import('/wails/runtime.js').catch(() => {})

createApp(App).use(createPinia()).use(i18n).mount('#app')
