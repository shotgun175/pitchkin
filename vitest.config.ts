import { generateKeyPairSync, randomBytes, randomInt } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { compileTime, flavorFrom } from './apps/web/config/flavor.ts';
import { tokensPlugin } from './apps/web/config/tokens-plugin.ts';
import { catalogPlugin } from './apps/web/src/lib/i18n/catalog-plugin.ts';
import { ensureAppConfig } from './scripts/lib/app-config.mjs';
import { partOf } from './scripts/lib/parts.mjs';

declare module 'vitest' {
  export interface ProvidedContext {
    runtime: 'node' | 'workerd' | 'webkit';
    fcRuns: number;
    fcSeed: number;
    simRuns: number;
    simPhones: number;
    simSeed: number;
    costFull: number;
  }
}

/** The Worker's compatibility date (spec 15.1); the workerd projects run at it. */
const COMPATIBILITY_DATE = '2026-10-01';

/** The repository root: the folder of this file, which Vite keeps when it bundles the config. */
const ROOT = fileURLToPath(new URL('.', import.meta.url));

ensureAppConfig(ROOT);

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

/** Whether this is the long run of the simulator, which npm starts by its script's name in any shell. */
const IS_LONG_SIM = process.env['npm_lifecycle_event'] === 'test:sim:nightly';
/** Whether this is the run that plays the whole days of the cost model, started in the same way. */
const IS_COST_RUN = process.env['npm_lifecycle_event'] === 'test:cost';

/** The engine tests every runtime runs (spec 12.2): golden cases, upcasters, regressions, vectors, the runtime probe. */
const ENGINE_EVERYWHERE = ['golden', 'upcast', 'regressions', 'vectors', 'runtime'].map(
  (folder) => `packages/engine/test/${folder}/**/*.test.ts`,
);

/** One migration set for a test-only binding. */
async function migrations(
  set: 'ledger' | 'receipts',
): Promise<Awaited<ReturnType<typeof readD1Migrations>>> {
  return readD1Migrations(join(ROOT, 'packages', 'db', 'migrations', set));
}

/** The committed schema snapshot, compared with what local D1 builds; empty until it exists. */
function schemaSnapshot(): string {
  const file = join(ROOT, 'packages', 'db', 'schema.snapshot.sql');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/**
 * The Worker's secrets for its tests, new on every start and never stored: a server key, and a VAPID
 * pair as the private key in JWK form and the public key as an uncompressed point.
 */
function testKeys(): { SERVER_KEY: string; VAPID_PRIVATE_KEY: string; VAPID_PUBLIC_KEY: string } {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
    format: 'jwk',
  });
  const point = [jwk.x ?? '', jwk.y ?? ''].map((part) => Buffer.from(part, 'base64url'));
  return {
    SERVER_KEY: randomBytes(32).toString('base64url'),
    VAPID_PRIVATE_KEY: JSON.stringify(jwk),
    VAPID_PUBLIC_KEY: Buffer.concat([Buffer.of(4), ...point]).toString('base64url'),
  };
}

/**
 * For the page around the browser tests. When a file cannot be loaded, Vite lays an error over that page, and
 * the next click of another test goes to the error. Vitest leaves no setting for it, so it gets an empty one.
 */
const NO_OVERLAY = `customElements.define('vite-error-overlay', class extends HTMLElement { close() { this.remove(); } });`;

/** Makes the parts of --shard about equal in time, where Vitest makes them equal in files. */
class EvenParts extends BaseSequencer {
  override async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (shard === undefined) return specs;
    const files = specs.map((spec) => ({
      spec,
      name: `${spec.moduleId.slice(root.length)} ${spec.project.name}`,
      size: statSync(spec.moduleId).size,
    }));
    return partOf(files, shard.index, shard.count).map(({ spec }) => spec);
  }
}

/**
 * The Vitest projects (spec 12.2). New projects go after these, which are never renamed. The Worker's
 * tests run at the bindings and the compatibility date of wrangler.jsonc. Coverage is a root setting in
 * Vitest 4, so npm run test:engine runs engine-node alone with --coverage.
 */
export default defineConfig({
  test: {
    allowOnly: false,
    sequence: { sequencer: EvenParts },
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
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: './wrangler.jsonc', environment: 'test' },
            miniflare: {
              bindings: {
                LEDGER_MIGRATIONS: await migrations('ledger'),
                RECEIPTS_MIGRATIONS: await migrations('receipts'),
                ...testKeys(),
              },
            },
          })),
        ],
        test: {
          name: 'worker',
          include: ['apps/worker/test/**/*.test.ts'],
          setupFiles: ['apps/worker/test/net-guard.ts', 'apps/worker/test/setup.ts'],
          // On a busy machine all tests stand still for seconds now and then.
          testTimeout: 30_000,
          provide: {
            runtime: 'workerd',
            fcRuns: 100,
            fcSeed: SEED,
            simRuns: fromEnvironment('SIM_RUNS', IS_LONG_SIM ? 20_000 : 100, 1),
            simPhones: fromEnvironment('SIM_PHONES', IS_LONG_SIM ? 12 : 6, 3),
            simSeed: fromEnvironment('SIM_SEED', randomInt(2 ** 31 - 1), 0),
            // 1 also plays the two whole days of the cost model, which takes minutes.
            costFull: fromEnvironment('COST_FULL', IS_COST_RUN ? 1 : 0, 0),
          },
        },
      },
      {
        extends: true,
        plugins: [catalogPlugin({ pseudo: true })],
        define: compileTime(flavorFrom({})),
        test: {
          name: 'app-node',
          include: ['apps/web/test/node/**/*.test.ts'],
          environment: 'node',
          // Each run is a whole story of several phones, so fewer of them than the engine's.
          provide: {
            runtime: 'node',
            fcRuns: fromEnvironment('PITCHKIN_FC_RUNS', 100, 1),
            fcSeed: SEED,
          },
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
              d1Databases: ['LEDGER', 'RECEIPTS'],
              bindings: {
                LEDGER_MIGRATIONS: await migrations('ledger'),
                RECEIPTS_MIGRATIONS: await migrations('receipts'),
                SCHEMA_SNAPSHOT: schemaSnapshot(),
              },
            },
          })),
        ],
        test: {
          name: 'db',
          include: ['packages/db/test/**/*.test.ts'],
          setupFiles: ['packages/db/test/setup.ts'],
          // As for the Worker.
          testTimeout: 30_000,
        },
      },
      {
        extends: true,
        // Components run without SvelteKit, so nothing they import may need it; ESLint sees to that.
        plugins: [svelte({ configFile: false }), catalogPlugin({ pseudo: true }), tokensPlugin()],
        define: compileTime(flavorFrom({})),
        // Only for the real layout of the routes, which hears of the router.
        resolve: {
          alias: {
            '$app/navigation': join(ROOT, 'apps/web/test/browser/fixtures/navigation.ts'),
            '$app/state': join(ROOT, 'apps/web/test/browser/fixtures/state.svelte.ts'),
          },
        },
        test: {
          name: 'app-browser',
          include: ['apps/web/test/browser/**/*.test.ts'],
          // Pages for each browser. Vitest does not hand --maxWorkers on to a project, and would open up to 12;
          // VITEST_MAX_WORKERS wins over this. Projects with another number need a turn of their own, so these
          // begin when the others are through.
          maxWorkers: 3,
          sequence: { groupOrder: 1 },
          browser: {
            enabled: true,
            // The day there is far ahead of the day of most people, which finds a date that moves.
            provider: playwright({ contextOptions: { timezoneId: 'Pacific/Kiritimati' } }),
            headless: true,
            screenshotFailures: false,
            orchestratorScripts: [{ type: 'text/javascript', content: NO_OVERLAY }],
            instances: [{ browser: 'chromium' }, { browser: 'webkit' }],
          },
        },
      },
    ],
  },
});
