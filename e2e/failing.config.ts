import { defineConfig } from '@playwright/test';
import type { PitchkinOptions } from './fixtures';
import config from './playwright.config';

/**
 * The tests in failing/ that have to fail. harness.spec.ts runs them, in a Playwright of their own, and holds what
 * they said against the right words. The servers are not needed, and the order matters: one after the other.
 */
export default defineConfig<PitchkinOptions>({
  ...config,
  testDir: './failing',
  webServer: [],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: { ...config.use, screenshot: 'only-on-failure' },
});
