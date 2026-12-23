import { defineConfig, devices } from '@playwright/test';
import type { PitchkinOptions } from './fixtures';

/** The owner's phone profile (spec 12.6): 390 by 664 (height shortened for the browser toolbars), scale 3, mobile, touch. */
const IPHONE = {
  ...devices['iPhone 14'],
  viewport: { width: 390, height: 664 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
};

/**
 * The seven Playwright projects of spec 12.6. The webServer (the Auth emulator and wrangler dev),
 * the screen inventory and the accessibility exceptions come with the app's first screens.
 */
export default defineConfig<PitchkinOptions>({
  testDir: './specs',
  outputDir: './test-results',
  forbidOnly: true,
  fullyParallel: true,
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['github']] : [['list']],
  use: {
    // Nothing listens on port 9, so whatever is not for this machine fails to connect. The other
    // half of the guard, in fixtures.ts, records what the test's own pages ask for.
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
    { name: 'iphone-chromium', use: { ...IPHONE, browserName: 'chromium' } },
    { name: 'android-chromium', use: { ...devices['Pixel 7'] } },
    {
      name: 'reflow-320',
      use: { ...devices['Desktop Chrome'], viewport: { width: 320, height: 664 } },
    },
    {
      name: 'desktop-keyboard',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    { name: 'firefox-policy', use: { ...devices['Desktop Firefox'] } },
  ],
});
