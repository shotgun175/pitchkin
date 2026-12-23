import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

declare module 'vitest' {
  export interface ProvidedContext {
    runtime: 'node' | 'workerd' | 'webkit';
    fcRuns: number;
    fcSeed: number;
  }
}

/** The Worker's compatibility date (spec 15.1); the workerd projects run at it. */
const COMPATIBILITY_DATE = '2026-10-01';

/** The repository root: the folder of this file, which Vite keeps when it bundles the config. */
const ROOT = fileURLToPath(new URL('.', import.meta.url));

/**
 * Reads a whole number from the environment, or the fallback. The nightly sets these (spec 12.2, L8).
 * Anything else throws: with NaN or 0 runs every property would pass without running.
 */
function fromEnvironment(name: string, fallback: number, least: number): number {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  const number = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(number) || number < least)
    throw new Error(`${name} is "${value}"; it takes a whole number of at least ${least}`);
  return number;
}

/** The fast-check seed: fixed at pull request depth so a failure replays exactly. */
const SEED = fromEnvironment('PITCHKIN_FC_SEED', 20_261_016, 0);

/** The engine tests every runtime runs (spec 12.2): golden cases, upcasters, regressions, vectors, the runtime probe. */
const ENGINE_EVERYWHERE = ['golden', 'upcast', 'regressions', 'vectors', 'runtime'].map(
  (folder) => `packages/engine/test/${folder}/**/*.test.ts`,
);

/** The ledger migrations for the db project's test-only binding; none until the folder exists. */
async function ledgerMigrations(): Promise<Awaited<ReturnType<typeof readD1Migrations>>> {
  const folder = join(ROOT, 'packages', 'db', 'migrations', 'ledger');
  return existsSync(folder) ? readD1Migrations(folder) : [];
}

/** The committed schema snapshot, compared with what local D1 builds; empty until it exists. */
function ledgerSnapshot(): string {
  const file = join(ROOT, 'packages', 'db', 'schema.snapshot.sql');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/**
 * The Vitest projects (spec 12.2). New projects go after these, which are never renamed; `worker`
 * moves into workerd with cloudflareTest() once the Worker has code. Coverage is a root setting in
 * Vitest 4, so npm run test:engine runs engine-node alone with --coverage.
 */
export default defineConfig({
  test: {
    allowOnly: false,
    coverage: {
      provider: 'v8',
      include: ['packages/engine/src/**/*.ts'],
      reportsDirectory: 'coverage/engine',
      reporter: ['text-summary', 'json-summary'],
      // Functions and statements catch a one-line function that no test calls.
      thresholds: {
        lines: 95,
        branches: 95,
        functions: 95,
        statements: 95,
        'packages/engine/src/money/**': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        'packages/engine/src/splits/**': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
        'packages/engine/src/fold/**': {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'scripts',
          include: ['scripts/test/**/*.test.ts'],
          environment: 'node',
          // Many of these tests build real git repositories, which takes several times longer while
          // every project runs at once.
          testTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'engine-node',
          include: ['packages/engine/test/**/*.test.ts', 'packages/testkit/test/**/*.test.ts'],
          environment: 'node',
          provide: {
            runtime: 'node',
            fcRuns: fromEnvironment('PITCHKIN_FC_RUNS', 1_000, 1),
            fcSeed: SEED,
          },
        },
      },
      {
        extends: true,
        test: { name: 'worker', include: ['apps/worker/test/**/*.test.ts'], environment: 'node' },
      },
      {
        extends: true,
        test: {
          name: 'app-node',
          include: ['apps/web/test/node/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        extends: true,
        plugins: [cloudflareTest({ miniflare: { compatibilityDate: COMPATIBILITY_DATE } })],
        test: {
          name: 'engine-workerd',
          include: [...ENGINE_EVERYWHERE, 'packages/engine/test/properties/**/*.test.ts'],
          provide: { runtime: 'workerd', fcRuns: 100, fcSeed: SEED },
        },
      },
      {
        extends: true,
        test: {
          name: 'engine-webkit',
          include: ENGINE_EVERYWHERE,
          provide: { runtime: 'webkit', fcRuns: 100, fcSeed: SEED },
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            screenshotFailures: false,
            instances: [{ browser: 'webkit' }],
          },
        },
      },
      {
        extends: true,
        plugins: [
          cloudflareTest(async () => ({
            miniflare: {
              compatibilityDate: COMPATIBILITY_DATE,
              d1Databases: ['LEDGER'],
              bindings: {
                LEDGER_MIGRATIONS: await ledgerMigrations(),
                LEDGER_SNAPSHOT: ledgerSnapshot(),
              },
            },
          })),
        ],
        test: {
          name: 'db',
          include: ['packages/db/test/**/*.test.ts'],
          setupFiles: ['packages/db/test/setup.ts'],
        },
      },
    ],
  },
});
