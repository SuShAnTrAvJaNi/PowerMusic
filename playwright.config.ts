import { defineConfig } from '@playwright/test';

// Default: test the production build served under /PowerMusic/ (run `npm run build` first).
// PM_TARGET=dev: test the Vite dev server at the root. Service worker tests are skipped there.
const DEV = process.env.PM_TARGET === 'dev';
const URL_ROOT = DEV ? 'http://localhost:5173/' : 'http://localhost:4173/PowerMusic/';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: URL_ROOT,
    trace: 'retain-on-failure',
    // Optional: point at a locally installed Chrome, e.g. PM_CHROME_PATH=/usr/bin/google-chrome
    launchOptions: process.env.PM_CHROME_PATH
      ? { executablePath: process.env.PM_CHROME_PATH }
      : {},
  },
  projects: [
    {
      name: 'mobile-390x844',
      use: { viewport: { width: 390, height: 844 } },
    },
    {
      name: 'desktop-1440x900',
      use: { viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: DEV ? 'npx vite --port 5173 --strictPort' : 'node scripts/serve-subpath.mjs',
    url: URL_ROOT,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
