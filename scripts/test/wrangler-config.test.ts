import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

type Database = { binding: string; database_id: string };
type Environment = {
  name?: string;
  account_id?: string;
  workers_dev?: boolean;
  preview_urls?: boolean;
  triggers?: { crons: string[] };
  observability?: { logs?: { invocation_logs?: boolean } };
  secrets?: { required?: string[] };
  define?: Record<string, string>;
  ratelimits?: { name: string }[];
  ai?: unknown;
  version_metadata?: unknown;
  assets?: unknown;
  d1_databases: Database[];
  vars: Record<string, string>;
};
type Config = Environment & { send_metrics?: boolean; env: Record<string, Environment> };

const TEXT = readFileSync('wrangler.jsonc', 'utf8');
const parsed = ts.parseConfigFileTextToJson('wrangler.jsonc', TEXT);
const production = parsed.config as Config;
const { env } = production;
const everywhere: Record<string, Environment> = { production, ...env };
const LOCAL = ['dev', 'test', 'e2e'];

/** The environments a condition holds in, by name. */
const where = (holds: (environment: Environment) => boolean): string[] =>
  Object.entries(everywhere)
    .filter(([, environment]) => holds(environment))
    .map(([name]) => name);

describe('wrangler.jsonc', () => {
  it('parses, and holds production at the top level beside four environments', () => {
    expect(parsed.error).toBeUndefined();
    expect(Object.keys(everywhere)).toEqual(['production', 'staging', ...LOCAL]);
    expect(production.vars['ENVIRONMENT']).toBe('prod');
    expect(production.name).toBe('app');
    expect(env['staging']?.name).toBe('app');
  });

  it('keeps production closed: no invocation logs, no preview addresses, three required secrets', () => {
    expect(production.observability?.logs?.invocation_logs).toBe(false);
    expect(production.preview_urls).toBe(false);
    const secrets = ['SERVER_KEY', 'VAPID_PRIVATE_KEY', 'CF_ANALYTICS_TOKEN'];
    expect(production.secrets?.required).toEqual(secrets);
    expect(env['staging']?.secrets?.required).toEqual(secrets);
    for (const name of LOCAL) expect(env[name]?.secrets, name).toBeUndefined();
  });

  it('sends no usage data from the computer of whoever runs wrangler here', () => {
    expect(production.send_metrics).toBe(false);
  });

  it('never passes logs or preview addresses on to another environment with a weaker value', () => {
    for (const [name, environment] of Object.entries(env)) {
      expect(environment.observability, name).toBeUndefined();
      expect(environment.preview_urls, name).toBeUndefined();
    }
  });

  it('turns the sign-in emulator on only where nothing is deployed, and the test hooks only in test', () => {
    expect(where((each) => each.define?.['__DEV_AUTH_EMULATOR__'] === 'true')).toEqual(LOCAL);
    expect(where((each) => each.define?.['__TEST_HOOKS__'] === 'true')).toEqual(['test']);
    // Every environment sets both, because a define that is missing would stay a free name.
    for (const [name, { define }] of Object.entries(everywhere))
      expect(Object.keys(define ?? {}), name).toEqual(['__DEV_AUTH_EMULATOR__', '__TEST_HOOKS__']);
  });

  it('gives an environment that is never deployed no address, no cron, no AI and the local origin', () => {
    expect(where((each) => each.workers_dev === false)).toEqual(LOCAL);
    expect(production.workers_dev).toBe(true);
    for (const name of LOCAL) {
      const each = env[name] as Environment;
      expect(each.triggers?.crons, name).toEqual([]);
      expect(each.ai, name).toBeUndefined();
      expect(each.vars, name).toMatchObject({
        ENVIRONMENT: 'dev',
        APP_ORIGIN: 'http://localhost:5173',
        RP_ID: 'localhost',
        FIREBASE_PROJECT_ID: 'demo-pitchkin',
        CAP_SCALE: name === 'e2e' ? '100' : '1',
      });
    }
  });

  it('counts anonymous requests everywhere but in the suites, which all come from one address', () => {
    expect(where((each) => each.ratelimits === undefined)).toEqual(['test', 'e2e']);
  });

  it('gives each database of an environment its own id, and staging one receipt database', () => {
    const names = (each: Environment): string[] => each.d1_databases.map(({ binding }) => binding);
    for (const [name, each] of Object.entries(everywhere)) {
      const ids = each.d1_databases.map((database) => database.database_id);
      expect(new Set(ids).size, name).toBe(ids.length);
      expect(names(each), name).toEqual(
        name === 'staging' ? ['LEDGER', 'RECEIPTS_1'] : ['LEDGER', 'RECEIPTS_1', 'RECEIPTS_2'],
      );
    }
    const all = Object.values(everywhere).flatMap((each) => each.d1_databases);
    expect(new Set(all.map((database) => database.database_id)).size).toBe(all.length);
  });

  it('repeats in every environment the vars wrangler does not pass down', () => {
    for (const [name, each] of Object.entries(everywhere)) {
      expect(Object.keys(each.vars), name).toEqual(Object.keys(production.vars));
      expect(each.version_metadata, name).toEqual({ binding: 'CF_VERSION_METADATA' });
    }
  });

  it('serves the app beside the API, in dev and test from a folder that needs no build', () => {
    const from = (directory: string): unknown => ({
      directory,
      not_found_handling: 'single-page-application',
      run_worker_first: ['/api/*'],
    });
    expect(production.assets).toEqual(from('apps/web/build'));
    // wrangler passes the block of the top level down, so staging serves the same folder.
    expect(env['staging']?.assets).toBeUndefined();
    expect(env['dev']?.assets).toEqual(from('apps/web/static'));
    expect(env['test']?.assets).toEqual(from('apps/web/static'));
    expect(env['e2e']?.assets).toEqual(from('apps/web/build-e2e'));
  });

  it('sends between 1 and 40 pushes a run wherever pushes are real', () => {
    const real = Object.entries(everywhere).filter(
      ([, each]) => each.vars['ENVIRONMENT'] !== 'dev',
    );
    expect(real.map(([name]) => name)).toEqual(['production', 'staging']);
    for (const [name, { vars }] of real) {
      expect(vars['PUSH_PER_RUN'], name).toMatch(/^[1-9]\d?$/);
      expect(Number.parseInt(vars['PUSH_PER_RUN'] ?? '', 10), name).toBeLessThanOrEqual(40);
    }
  });

  it('keeps production and staging on two accounts', () => {
    const accounts = [production, env['staging']].map((each) => each?.account_id);
    expect(accounts.every((account) => /^[0-9a-f]{32}$/.test(account ?? ''))).toBe(true);
    expect(new Set(accounts).size).toBe(2);
    for (const each of [production, env['staging']])
      expect(each?.vars['CF_ACCOUNT_ID']).toBe(each?.account_id);
  });

  it('holds nothing that looks like a private key', () => {
    expect(TEXT).not.toContain('BEGIN');
    expect(TEXT).not.toMatch(/\\?"d\\?"\s*:/);
    for (const [name, { vars }] of Object.entries(everywhere))
      for (const secret of ['SERVER_KEY', 'VAPID_PRIVATE_KEY', 'CF_ANALYTICS_TOKEN'])
        expect(vars[secret], `${name} ${secret}`).toBeUndefined();
  });
});
