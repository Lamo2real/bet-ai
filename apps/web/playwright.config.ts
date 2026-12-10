import { defineConfig, devices } from '@playwright/test';
import { API_URL, WEB_PORT, WEB_URL } from './e2e/support/env.mjs';

/**
 * End-to-end and responsive suite. It starts its own stack on dedicated ports:
 * the real Python API (STAGE=local, throwaway PostgreSQL, DEMO seed) and the Vite dev server
 * proxying /v1 to it. Nothing is reused, so every run starts from the same DEMO world.
 *
 * Tests share one database, so they run one at a time (the flows change settings and picks).
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './e2e/.artifacts/test-results',
  globalTeardown: './e2e/support/global-teardown.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: './e2e/.artifacts/html-report' }],
    ['json', { outputFile: './e2e/.artifacts/results.json' }],
  ],
  use: {
    baseURL: WEB_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  webServer: [
    {
      command: 'node e2e/support/start-api.mjs',
      url: `${API_URL}/v1/health`,
      reuseExistingServer: !!process.env.E2E_REUSE,
      // The first start initialises PostgreSQL, migrates and builds the DEMO world.
      timeout: 240_000,
      // Set E2E_VERBOSE=1 to see the API log in the test output.
      stdout: process.env.E2E_VERBOSE ? 'pipe' : 'ignore',
      stderr: process.env.E2E_VERBOSE ? 'pipe' : 'ignore',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
    {
      command: `npx vite --port ${WEB_PORT} --strictPort --host localhost`,
      url: WEB_URL,
      reuseExistingServer: !!process.env.E2E_REUSE,
      timeout: 120_000,
      // VITE_UPDATE_CHECK=on: the new-version check runs in dev too, so update-prompt.spec.ts can test it.
      // Other specs never see the prompt: the dev server serves this build's own id at /version.json.
      env: { API_PROXY_TARGET: API_URL, VITE_UPDATE_CHECK: 'on' },
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
  ],
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Cross-browser smoke: only tests tagged @cross (they set their own 390x844 and 1440x900 viewports).
    { name: 'firefox', grep: /@cross/, use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', grep: /@cross/, use: { ...devices['Desktop Safari'] } },
  ],
});
