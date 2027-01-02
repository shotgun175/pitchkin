import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import { parseConfig, type Config } from '../../src/env';
import { pinEnvironment } from '../../src/mw/envpin';
import { Usage } from '../../src/mw/usage';
import { ROUTES } from '../../src/routes';
import { ledger } from '../helpers/db';
import { memoryLogger, recordingDb } from '../helpers/fakes';
import { callRoutes, problemOf } from '../helpers/request';
import { PROBES } from '../helpers/routes';

const ALL = [...ROUTES, ...PROBES];
const PROBE = '/api/probe/1/read';
const PROD: Config = {
  ...parseConfig(env),
  environment: 'prod',
  firebaseApiKey: 'key',
  vapidPublicKey: 'key',
};

beforeEach(() => overrideDeps({ log: memoryLogger() }));
afterEach(() => overrideDeps(null));

/** Changes one row of meta. */
async function setMeta(key: string, value: string): Promise<void> {
  await env.LEDGER.prepare(
    'INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  )
    .bind(key, value)
    .run();
}

/** The answers of two routes, health among them. */
async function answers(): Promise<unknown[]> {
  return [
    await problemOf(await callRoutes(ALL, '/api/health')),
    await problemOf(await callRoutes(ALL, PROBE)),
  ];
}
const REFUSED = [
  [503, 'misconfigured'],
  [503, 'misconfigured'],
];
const TAKEN = [
  [200, null],
  [200, null],
];

/** How often the meta check ran on a recorded database. */
const checks = (db: ReturnType<typeof recordingDb>): number =>
  db.calls.flat().filter(({ sql, params }) => {
    return sql === HOT_STATEMENTS.metaRead && String(params[0]).includes('firebase_issuer');
  }).length;

// The first test runs before any request passed the check in this isolate.
describe('the environment pin', () => {
  it.each([
    ['environment', 'staging', 'dev'],
    ['firebase_issuer', 'https://securetoken.google.com/other', null],
    ['app_origin', 'https://app.pitchkin.workers.dev', 'http://localhost:5173'],
    ['schema_version', '0', '1'],
    ['schema_version', 'x', '1'],
  ])(
    'refuses every route while %s is %s, and passes once it is right',
    async (key, wrong, right) => {
      overrideDeps({ log: memoryLogger(), env: { ...parseConfig(env) } });
      await setMeta(key, wrong);
      expect(await answers()).toEqual(REFUSED);
      await setMeta(key, right ?? 'https://securetoken.google.com/demo-pitchkin');
      expect(await answers()).toEqual(TAKEN);
    },
  );

  it('refuses while a row is missing, and takes a later schema', async () => {
    overrideDeps({ log: memoryLogger(), env: { ...parseConfig(env) } });
    await env.LEDGER.prepare("DELETE FROM meta WHERE key = 'environment'").run();
    expect(await answers()).toEqual(REFUSED);
    await setMeta('environment', 'dev');
    await setMeta('schema_version', '12');
    expect(await answers()).toEqual(TAKEN);
    await setMeta('schema_version', '1');
  });

  it('asks once, and again only after a failure', async () => {
    const config = { ...parseConfig(env) };
    const first = recordingDb(ledger());
    overrideDeps({ log: memoryLogger(), env: config, db: new CountingDb(first) });
    await setMeta('environment', 'prod');
    await callRoutes(ALL, PROBE);
    await callRoutes(ALL, PROBE);
    expect(checks(first)).toBe(2);
    await setMeta('environment', 'dev');
    await callRoutes(ALL, PROBE);
    expect(checks(first)).toBe(3);
    await callRoutes(ALL, PROBE);
    await callRoutes(ALL, '/api/health');
    expect(checks(first)).toBe(3);
  });

  it.each<[string, Partial<Config>]>([
    ['the Firebase key', { firebaseApiKey: '' }],
    ['the push key', { vapidPublicKey: '' }],
  ])('refuses an empty value of %s outside dev', async (_name, change) => {
    await setMeta('environment', 'prod');
    try {
      overrideDeps({ log: memoryLogger(), env: { ...PROD, ...change } });
      expect(await answers()).toEqual(REFUSED);
      overrideDeps({ log: memoryLogger(), env: { ...PROD } });
      expect(await answers()).toEqual(TAKEN);
    } finally {
      await setMeta('environment', 'dev');
    }
    // In dev both may be empty.
    overrideDeps({ log: memoryLogger(), env: { ...parseConfig(env), ...change } });
    expect(await answers()).toEqual(TAKEN);
  });

  it('refuses a setting that is no whole number', async () => {
    const config = parseConfig({ ...env, CAP_SCALE: 'many' });
    overrideDeps({ log: memoryLogger(), env: config });
    expect(await answers()).toEqual(REFUSED);
  });

  it.each(['', 'short', 'A'.repeat(44), 'not base64!'])(
    'refuses the server key %j',
    async (serverKey) => {
      overrideDeps({ log: memoryLogger(), env: { ...parseConfig(env), serverKey } });
      expect(await answers()).toEqual(REFUSED);
    },
  );

  it.each([
    '',
    'localhost:5173',
    'not an address',
    'http://localhost:5173/',
    'http://localhost:5173/app',
    'ftp://localhost:5173',
    'HTTP://LOCALHOST:5173',
  ])('refuses the app origin %j, with every header', async (appOrigin) => {
    const good = await callRoutes(ALL, '/api/nothing');
    overrideDeps({ log: memoryLogger(), env: { ...parseConfig(env), appOrigin } });
    expect(await answers()).toEqual(REFUSED);
    const refused = await callRoutes(ALL, '/api/health');
    // A 404 has the header set of every error.
    expect([...refused.headers].filter(([name]) => name !== 'content-length')).toEqual(
      [...good.headers].filter(([name]) => name !== 'content-length'),
    );
    // The cron run has no host to check, so the pin itself refuses too.
    const deps = { env: { ...parseConfig(env), appOrigin }, db: new CountingDb(ledger()) };
    await setMeta('app_origin', appOrigin);
    try {
      expect(await pinEnvironment(deps)).toBe(false);
    } finally {
      await setMeta('app_origin', 'http://localhost:5173');
    }
  });

  it('never writes to a database that is not the right one', async () => {
    const recorded = recordingDb(ledger());
    const config = { ...parseConfig(env), environment: 'staging' as const, firebaseApiKey: '' };
    const usage = new Usage();
    overrideDeps({ log: memoryLogger(), env: config, db: new CountingDb(recorded), usage });
    await callRoutes(ALL, PROBE);
    expect(recorded.calls).toEqual([]);
  });
});
