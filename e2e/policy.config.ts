import { defineConfig } from '@playwright/test';
import type { PitchkinOptions } from './fixtures';
import config from './playwright.config';

/**
 * Holds the app as it is deployed to its content policy and its headers, in the three engines. Everything but
 * the tests, the build and the browsers is as in playwright.config.ts, the proxy that lets nothing out too.
 */
export default defineConfig<PitchkinOptions>({
  ...config,
  testDir: './specs-policy',
  // What the policy refuses is no matter of luck, and the invite of the owner works once in a run.
  retries: 0,
  // Without a second try a busy computer must not look like a refusal: Firefox once took over 5 seconds to start.
  expect: { timeout: 15_000 },
  webServer: [config.webServer ?? []].flat().map((server) => ({
    ...server,
    command: 'node scripts/e2e-stack.mjs --assets apps/web/build',
  })),
  projects: (['chromium', 'webkit', 'firefox'] as const).map((name) => ({
    name,
    use: { browserName: name },
  })),
});
