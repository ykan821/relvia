import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ command }) => ({
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Dev-only: the desktop runtime URL resolves to an empty stub so
      // import-analysis doesn't fail; the build externalizes it instead
      // (see build.rollupOptions.external).
      ...(command === 'serve' && {
        '/wails/runtime.js': fileURLToPath(
          new URL('./src/wails-runtime-stub.ts', import.meta.url),
        ),
      }),
    },
  },
  build: {
    // Output into the Go package so it can be embedded at build time.
    outDir: '../internal/transport/http/dist',
    emptyOutDir: true,
    license: true,
    rollupOptions: {
      // The Wails runtime bridge is served by the desktop shell's asset
      // server at runtime; it must not be bundled.
      external: ['/wails/runtime.js'],
    },
  },
  server: {
    // The proxy can access saved connections without authentication.
    host: '127.0.0.1',
    strictPort: true,
    proxy: {
      '/rpc': 'http://127.0.0.1:8787',
      '/export/download': 'http://127.0.0.1:8787',
    },
  },
}))
