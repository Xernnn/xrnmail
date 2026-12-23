import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()], resolve: { alias: { ...shared, '@main': resolve('src/main') } } },
  preload: { plugins: [externalizeDepsPlugin()], resolve: { alias: shared } },
  renderer: {
    resolve: { alias: { ...shared, '@renderer': resolve('src/renderer/src') } },
    plugins: [react()],
    // The second page is the viewer documents are drawn by, in a view of its own (main/look.ts).
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html'), viewer: resolve('src/renderer/viewer.html') } } }
  }
})
