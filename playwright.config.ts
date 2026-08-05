import { defineConfig, devices } from '@playwright/test';

/**
 * Browser gates (S5/S6).
 *
 * One worker and a fixed viewport: the visual-regression baselines in S6 are
 * pixel comparisons, and parallel workers sharing a GPU produce enough variance
 * to make a 0.1% threshold meaningless.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI === 'true' ? [['list']] : [['list']],
  timeout: 120_000,
  expect: { timeout: 20_000 },

  use: {
    baseURL: 'http://127.0.0.1:5178',
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    trace: 'retain-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        deviceScaleFactor: 1,
        launchOptions: {
          args: [
            // Deterministic-as-possible rendering for pixel diffs.
            '--force-color-profile=srgb',
            '--disable-lcd-text',
            '--disable-font-subpixel-positioning',
            '--hide-scrollbars',
          ],
        },
      },
    },
  ],

  webServer: {
    command: 'pnpm --filter @slotforge/presentation exec vite --port 5178 --strictPort',
    url: 'http://127.0.0.1:5178',
    reuseExistingServer: true,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
