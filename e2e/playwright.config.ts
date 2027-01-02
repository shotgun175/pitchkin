import { defineConfig, devices } from '@playwright/test';
import type { PitchkinOptions } from './fixtures';
import { appPort, ROOT } from './stack';

/** The owner's phone profile (spec 12.6): 390 by 664 (height shortened for the browser toolbars), scale 3, mobile, touch. */
const IPHONE = {
  ...devices['iPhone 14'],
  viewport: { width: 390, height: 664 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
};

const APP = `http://localhost:${appPort()}`;

/** Of the projects that this names no screen is swept: the others hold every screen to all that is asked. */
const NO_SWEEP = { testIgnore: '**/sweep*.spec.ts' };

/**
 * The seven Playwright projects of spec 12.6, on the stack of scripts/e2e-stack.mjs. screens.ts lists the
 * screens that sweep.spec.ts holds to the checks of sweep.ts, and a11y-exceptions.ts what it lets pass.
 */
export default defineConfig<PitchkinOptions>({
  testDir: './specs',
  outputDir: './test-results',
  forbidOnly: true,
  fullyParallel: true,
  retries: process.env['CI'] ? 1 : 0,
  // The limit of a test cannot end a worker process that stands still. This one does, while the job on GitHub
  // still has the time to say so and to keep the traces.
  ...(process.env['CI'] ? { globalTimeout: 14 * 60_000 } : {}),
  // A pull request may retry a test; the nightly run and the one before a tag say which need it (spec 12.8).
  failOnFlakyTests: process.env['E2E_SCOPE'] === 'full',
  reporter: [
    ['list'],
    ...(process.env['CI'] ? [['github'] as const] : []),
    ['./retry-reporter.ts'] as const,
  ],
  webServer: {
    command: 'node scripts/e2e-stack.mjs',
    cwd: ROOT,
    url: `${APP}/api/health`,
    timeout: 120_000,
    reuseExistingServer: false,
    // A Playwright that is killed can stop nothing, so the stack looks whether this process is still there.
    env: { E2E_PARENT: String(process.pid) },
    // Windows has no such signal: Playwright kills the stack there, and what is left cleans up by itself.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
  },
  use: {
    baseURL: APP,
    // fixtures.ts puts a proxy that records in the place of this server and keeps the bypass list. Nothing
    // listens on port 9, so a spec that forgets the fixtures still reaches this machine only.
    proxy: { server: 'http://127.0.0.1:9', bypass: 'localhost,127.0.0.1,[::1]' },
    locale: 'en-US',
    timezoneId: 'America/New_York',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'iphone-webkit', use: { ...IPHONE, browserName: 'webkit' } },
    {
      name: 'iphone-standalone',
      use: {
        ...IPHONE,
        browserName: 'webkit',
        viewport: { width: 390, height: 797 },
        standalone: true,
      },
    },
    { name: 'iphone-chromium', ...NO_SWEEP, use: { ...IPHONE, browserName: 'chromium' } },
    { name: 'android-chromium', use: { ...devices['Pixel 7'] } },
    {
      name: 'reflow-320',
      use: { ...devices['Desktop Chrome'], viewport: { width: 320, height: 664 } },
    },
    {
      name: 'desktop-keyboard',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    { name: 'firefox-policy', ...NO_SWEEP, use: { ...devices['Desktop Firefox'] } },
  ],
});
