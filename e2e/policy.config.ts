import { defineConfig } from '@playwright/test';
import type { PitchkinOptions } from './fixtures';
import config from './playwright.config';
import { isWholeWalk } from './policy-walk';

/**
 * Holds the app as it is deployed to its content policy and its headers, in the three engines. Everything but
 * the tests, the build and the browsers is as in playwright.config.ts, the proxy that lets nothing out too.
 */
export default defineConfig<PitchkinOptions>({
  ...config,
  testDir: './specs-policy',
  // What the policy refuses is no matter of luck, and the invite of the owner works once in a run.
  retries: 0,
  // The first start in WebKit takes some seconds on a busy computer. boot.spec.ts gives a screen less.
  expect: { timeout: 15_000 },
  // For a pull request it takes about a minute, in a job that has more to do. The whole walk takes about four on
  // a fast computer.
  ...(process.env['CI'] ? { globalTimeout: (isWholeWalk() ? 15 : 5) * 60_000 } : {}),
  webServer: [config.webServer ?? []].flat().map((server) => ({
    ...server,
    command: 'node scripts/e2e-stack.mjs --assets apps/web/build',
  })),
  projects: (['chromium', 'webkit', 'firefox'] as const).map((name) => ({
    name,
    // As a desktop, the WebKit of these tests has notices, and its page breaks down when the app looks for them
    // at a sign-out. As a phone it has none.
    use: { browserName: name, isMobile: name === 'webkit' },
  })),
});
