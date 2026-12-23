import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests run against the production single-file build (npm run build first),
 * served by `vite preview`, in the locally installed Chrome (no browser download needed).
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5181/',
    channel: 'chrome',
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    // /api goes nowhere: the tests stand in for the server, and never reach one running on this laptop.
    command: 'npx vite preview --port 5181 --strictPort',
    env: { API_PROXY_TARGET: 'http://127.0.0.1:9' },
    url: 'http://localhost:5181/',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
