import { env } from 'cloudflare:workers';
import { CSP_DIRECTIVES } from '@pitchkin/engine';
import { TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { DbError } from '../../src/db/errors';
import { overrideDeps, type Deps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { reply } from '../../src/mw/problem';
import { countDiag, flushUsage, Usage, type Metric } from '../../src/mw/usage';
import type { Db } from '../../src/ports/db';
import { defineRoute, type Ctx, type RouteDef } from '../../src/route';
import { ROUTES as HEALTH } from '../../src/routes';
import { dumpAll, ledger } from '../helpers/db';
import { memoryLogger } from '../helpers/fakes';
import { callRoutes } from '../helpers/request';

const MINUTE = 60_000;
const DAY = 86_400_000;

let log = memoryLogger();
let clock: TestClock;
let usage: Usage;

/** Replaces parts of the Worker beside the time, the log and the counts. */
function given(partial: Partial<Deps> = {}): void {
  overrideDeps({ log, clock, usage, ...partial });
}
beforeEach(async () => {
  log = memoryLogger();
  clock = testClock(TEST_EPOCH);
  usage = new Usage();
  given();
  await env.LEDGER.prepare('DELETE FROM usage_daily').run();
});
afterEach(() => overrideDeps(null));

/** What the next request does. */
let work: (ctx: Ctx) => unknown = () => undefined;
const ROUTES: readonly RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/api/probe/works',
    auth: 'none',
    body: null,
    limits: [],
    schema: null,
    handler: async (ctx) => {
      await work(ctx);
      return reply(ctx, { ok: true });
    },
  }),
];

/** Sends a request, a time after the last one. */
async function send(after = 0, does: typeof work = () => undefined): Promise<Response> {
  clock.advance(after);
  work = does;
  return callRoutes(ROUTES, '/api/probe/works');
}

/** The stored totals of a day. */
async function totals(day = '2026-10-15'): Promise<Record<string, number>> {
  const { results } = await env.LEDGER.prepare(
    'SELECT metric, value FROM usage_daily WHERE day = ?1',
  )
    .bind(day)
    .all<{ metric: string; value: number }>();
  return Object.fromEntries(results.map(({ metric, value }) => [metric, value]));
}

describe('the usage of a day', () => {
  it('is written once in 15 minutes, with the request in hand, and adds up', async () => {
    await send();
    await send(14 * MINUTE, (ctx) => ctx.count('ops', 3));
    await send(MINUTE);
    expect(await totals()).toEqual({});
    await send(1, (ctx) => ctx.count('join'));
    const first = await totals();
    expect(first).toMatchObject({ requests: 4, ops: 3, join: 1 });
    const queries = log.requests.slice(0, 3).reduce((sum, { q }) => sum + q, 0);
    // What the flush itself costs is in the next one.
    expect(first['d1_queries']).toBe(queries);

    await send(15 * MINUTE);
    expect(await totals()).toEqual(first);
    await send(1, (ctx) => ctx.count('ops', 2));
    const second = await totals();
    expect(second).toMatchObject({ requests: 6, ops: 5, join: 1 });
    const spent = log.requests[3];
    expect(second['d1_queries']).toBe(queries + (spent?.q ?? 0));
    expect(second['d1_rows_read']).toBeGreaterThan(0);
    expect(second['d1_rows_written']).toBe(spent?.rw);
  });

  it('counts requests that fail', async () => {
    await send();
    await send(MINUTE, () => {
      throw new Error('x');
    });
    await callRoutes(ROUTES, '/api/nothing');
    await send(15 * MINUTE);
    expect(await totals()).toMatchObject({ requests: 4 });
  });

  it('goes to the day it is written on', async () => {
    clock.advance(DAY - MINUTE);
    await send();
    await send(16 * MINUTE);
    expect(await totals()).toEqual({});
    expect(await totals('2026-10-16')).toMatchObject({ requests: 2 });
  });

  it('is never written while frozen or to a database that is not the right one', async () => {
    const config = parseConfig(env);
    const before = await dumpAll();
    for (const wrong of [{ maintenance: true }, { environment: 'staging' }]) {
      usage = new Usage();
      given({ env: { ...config, ...wrong } });
      await send();
      expect((await send(16 * MINUTE)).status).toBe(503);
      expect(await dumpAll()).toEqual(before);
    }
    // What was counted meanwhile is written once the database is right.
    given({ env: config });
    await send();
    await send(16 * MINUTE);
    expect(await totals()).toMatchObject({ requests: 4 });
  });

  it('is not written by health while frozen, which has passed the environment pin', async () => {
    given({ env: { ...parseConfig(env), maintenance: true } });
    const before = await dumpAll();
    for (const after of [0, 16 * MINUTE, 16 * MINUTE]) {
      clock.advance(after);
      expect((await callRoutes(HEALTH, '/api/health')).status).toBe(200);
    }
    expect(await dumpAll()).toEqual(before);
  });

  it('is kept when it cannot be written, and tried again 15 minutes later', async () => {
    await send();
    const inner = ledger();
    const refuses = (): Promise<never> => Promise.reject(new DbError('quota'));
    const broken: Db = { ...inner, run: refuses, batch: refuses };
    given({ db: new CountingDb(broken) });
    expect((await send(16 * MINUTE)).status).toBe(200);
    expect(log.errors).toEqual([{ rid: '', name: 'DbError', code: 'db_quota' }]);
    given();
    await send(MINUTE);
    expect(await totals()).toEqual({});
    await send(15 * MINUTE);
    expect(await totals()).toMatchObject({ requests: 4 });
  });

  it('is written at once when a run asks for it, and nothing is without counts', async () => {
    const deps = { db: new CountingDb(ledger()), usage };
    await flushUsage(deps, TEST_EPOCH);
    expect(deps.db.usage.queries).toBe(0);
    usage.add('push_sent', 2);
    await flushUsage(deps, TEST_EPOCH);
    expect(await totals()).toEqual({ push_sent: 2 });
    await flushUsage(deps, TEST_EPOCH);
    expect(await totals()).toEqual({ push_sent: 2 });
  });
});

describe('the counts of an attack', () => {
  const wrong = (ctx: Ctx): void => {
    ctx.count('recovery_fail');
    ctx.count('ops', 7);
  };

  it('are stored after the answer, at most once a minute, and nothing else with them', async () => {
    await send(0, wrong);
    expect(await totals()).toEqual({ recovery_fail: 1 });
    for (let i = 0; i < 5; i += 1) await send(12_000, wrong);
    expect(await totals()).toEqual({ recovery_fail: 1 });
    // The next request takes along what waited, whatever it is about.
    await send(1);
    expect(await totals()).toEqual({ recovery_fail: 6 });
    // The minute starts again with each time.
    await send(10_000, wrong);
    expect(await totals()).toEqual({ recovery_fail: 6 });
    await send(10 * MINUTE);
    expect(await totals()).toEqual({ recovery_fail: 7 });
    await send(5 * MINUTE);
    expect(await totals()).toMatchObject({ recovery_fail: 7, ops: 49, requests: 10 });
  });

  it('are stored sooner when 10 of them wait, of whatever kind', async () => {
    for (let i = 0; i < 10; i += 1) await send(100, wrong);
    expect(await totals()).toEqual({ recovery_fail: 1 });
    await send(100, (ctx) => ctx.count('signin_fail'));
    expect(await totals()).toEqual({ recovery_fail: 10, signin_fail: 1 });
    for (let i = 0; i < 29; i += 1) await send(100, wrong);
    expect(await totals()).toEqual({ recovery_fail: 30, signin_fail: 1 });
    await send(100, wrong);
    expect(await totals()).toEqual({ recovery_fail: 40, signin_fail: 1 });
  });

  it.each([
    'signin_fail',
    'recovery_fail',
    'wa_counter_regression',
    'join_cap',
    'join_fail',
  ] as const)('are those of %s', async (metric) => {
    await send(0, (ctx) => ctx.count(metric));
    expect(await totals()).toEqual({ [metric]: 1 });
  });

  it('are kept when they cannot be written', async () => {
    const inner = ledger();
    const refuses = (): Promise<never> => Promise.reject(new DbError('quota'));
    given({ db: new CountingDb({ ...inner, run: refuses, batch: refuses }) });
    expect((await send(0, wrong)).status).toBe(200);
    given();
    await send(MINUTE + 1);
    expect(await totals()).toEqual({ recovery_fail: 1 });
  });

  it('are not written while frozen', async () => {
    given({ env: { ...parseConfig(env), maintenance: true } });
    usage.add('recovery_fail', 1);
    await send();
    expect(await totals()).toEqual({});
  });
});

describe('the rows read in a day', () => {
  const HALF = 2_500_000;

  it('pass half the allowance by what is stored and what this isolate read since', async () => {
    const deps = { db: new CountingDb(ledger()), usage };
    expect(usage.pastHalf(TEST_EPOCH)).toBe(false);
    usage.add('d1_rows_read', HALF);
    expect(usage.pastHalf(TEST_EPOCH)).toBe(false);
    usage.add('d1_rows_read', 1);
    expect(usage.pastHalf(TEST_EPOCH)).toBe(true);

    // Other isolates have added to the day.
    await env.LEDGER.prepare(
      "INSERT INTO usage_daily (day, metric, value) VALUES ('2026-10-15', 'd1_rows_read', 2000000)",
    ).run();
    usage.take();
    usage.add('d1_rows_read', 1_000);
    await flushUsage(deps, TEST_EPOCH);
    expect(usage.pastHalf(TEST_EPOCH)).toBe(false);
    usage.add('d1_rows_read', 499_000);
    expect(usage.pastHalf(TEST_EPOCH)).toBe(false);
    usage.add('d1_rows_read', 1);
    expect(usage.pastHalf(TEST_EPOCH)).toBe(true);
    // The next day starts from nothing but what is not written yet.
    expect(usage.pastHalf(TEST_EPOCH + DAY)).toBe(false);
  });
});

describe('the metrics', () => {
  it('have every one a security alert needs', () => {
    const needed: Record<string, Metric> = {
      joins: 'join',
      join_fail: 'join_fail',
      signin_fail: 'signin_fail',
      recovery_fail: 'recovery_fail',
      bad_origin: 'bad_origin',
      csp: 'csp',
      wa_counter_regression: 'wa_counter_regression',
      join_cap: 'join_cap',
      join_after_reset: 'join_after_reset',
    };
    for (const metric of Object.values(needed)) usage.add(metric, 1);
    expect(Object.keys(usage.take())).toHaveLength(9);
  });

  it('count what a phone tells of its content policy, by known directives only', async () => {
    const dirs = { 'img-src': 2, 'script-src-elem': 1, SENTINEL: 5 };
    await send(0, (ctx) => countDiag(ctx, { csp: 3, dirs, sums: 0 }));
    await send(0, (ctx) => countDiag(ctx, null));
    await send(0, (ctx) => countDiag(ctx, { csp: 0, dirs: {}, sums: 0 }));
    const counts = usage.take();
    expect(counts).toMatchObject({ csp: 3, 'csp:img-src': 2, 'csp:script-src-elem': 1 });
    expect(Object.keys(counts).filter((name) => name.startsWith('csp'))).toHaveLength(3);
    expect(CSP_DIRECTIVES).toContain('img-src');
    expect(counts).not.toHaveProperty('sums_off');
  });

  it('count the groups that do not add up on a phone', async () => {
    await send(0, (ctx) => countDiag(ctx, { csp: 0, dirs: {}, sums: 2 }));
    expect(usage.take()).toMatchObject({ sums_off: 2 });
  });
});
