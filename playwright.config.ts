import { defineConfig } from '@playwright/test'

/** Drives the built app against a fake Gmail (`npm run test:e2e` builds first). */
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  // One at a time on one computer. Every test starts and stops its own app, so CI's --shard may cut
  // between any two of them; without this it cuts between files, and one file holds most of the tests.
  workers: 1,
  fullyParallel: true,
  reporter: [['list']]
})
