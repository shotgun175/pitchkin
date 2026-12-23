import { env } from 'cloudflare:workers';
import { TEST_EPOCH, testClock, type TestClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { parseConfig, type Config } from '../../src/env';
import {
  addRowsRead,
  bucketName,
  CAPS,
  nextUtcDay,
  requireCap,
  requireRowBudget,
  takeCap,
  utcDay,
  type CapName,
} from '../../src/limits';
import { reply } from '../../src/mw/problem';
import { Usage } from '../../src/mw/usage';
import { defineRoute, type RouteDef } from '../../src/route';
import { dumpAll } from '../helpers/db';
import { memoryLogger } from '../helpers/fakes';
import { callRoutes, problemOf } from '../helpers/request';
import { makeAccount, makeDevice } from '../helpers/world';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 12 minutes and 30.5 seconds into an hour of the test day. */
const NOW = TEST_EPOCH + 5 * HOUR + 750_500;

let log = memoryLogger();
let clock: TestClock;

/** Replaces the settings beside the time and the log. */
function given(config: Partial<Config> = {}): void {
  const settings = { ...parseConfig(env), ...config };
  overrideDeps({ log, clock, env: settings, usage: new Usage() });
}
beforeEach(() => {
  log = memoryLogger();
  clock = testClock(NOW);
  given();
});
afterEach(() => overrideDeps(null));

/** Moves the time. */
function moveTo(ms: number): void {
  clock.advance(ms - clock.now());
}

/** A route that takes one of a cap; it answers whether it was allowed, or refuses. */
function taking(cap: CapName, ids: string[], listed: readonly CapName[] = [cap]): RouteDef[] {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/probe/takes',
      auth: 'none',
      body: null,
      limits: listed,
      schema: null,
      handler: async (ctx) => {
        if (cap === 'reset') return reply(ctx, { took: await takeCap(ctx, cap, ...ids) });
        await requireCap(ctx, cap, ...ids);
        return reply(ctx, { took: true });
      },
    }),
  ];
}

/** Sends to the route of a cap. */
const take = (cap: CapName, ids: string[], listed?: readonly CapName[]): Promise<Response> =>
  callRoutes(taking(cap, ids, listed), '/api/probe/takes');

/** Puts a counter at a number. */
async function setCounter(bucket: string, start: number, n: number): Promise<void> {
  await env.LEDGER.prepare(
    'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, ?2, ?3, ?4)',
  )
    .bind(bucket, start, n, start + DAY)
    .run();
}

/** The rows of one bucket. */
async function rowsOf(bucket: string): Promise<unknown[]> {
  const { results } = await env.LEDGER.prepare(
    'SELECT window_start, n, expires_at FROM counters WHERE bucket = ?1 ORDER BY window_start',
  )
    .bind(bucket)
    .all();
  return results;
}

/** Every cap: what it is taken for, its bucket, its limit, its window and what a refusal says. */
const TABLE: [CapName, string[], string, number, 'hour' | 'day', string | null][] = [
  ['join', ['g1', '1'], 'join:g1:1', 30, 'day', 'rate_limited'],
  ['rejoin', ['d1', 'g1'], 'rejoin:d1:g1', 10, 'day', 'rate_limited'],
  ['join_fail', ['d1'], 'join_fail:d1', 10, 'day', 'rate_limited'],
  ['invite_fail', ['d1'], 'invite_fail:d1', 10, 'day', 'rate_limited'],
  ['signin', ['s1'], 'signin:s1', 20, 'day', 'rate_limited'],
  ['fresh', ['d1'], 'fresh:d1', 30, 'day', 'rate_limited'],
  ['push_sub', ['d1'], 'push_sub:d1', 20, 'day', 'rate_limited'],
  ['reset', ['h1'], 'reset:h1', 3, 'day', null],
  ['reset_all', [], 'reset:*', 50, 'day', 'reset_busy'],
  ['recovery_fail', ['d1'], 'recovery_fail:d1', 10, 'day', 'rate_limited'],
  ['recovery_all', [], 'recovery:*', 60, 'hour', 'rate_limited'],
  ['pwned', ['d1'], 'pwned:d1', 10, 'day', 'rate_limited'],
  ['pwned_all', [], 'pwned:*', 300, 'day', 'rate_limited'],
  ['bootstrap', ['d1', 'g1'], 'bootstrap:d1:g1', 3, 'day', 'daily_cap'],
  ['history', ['d1'], 'history:d1', 300, 'day', 'daily_cap'],
  ['forget', ['d1'], 'forget:d1', 3, 'day', 'daily_cap'],
];

describe('the caps', () => {
  it('are all in the table', () => {
    expect(TABLE.map(([cap]) => cap).sort()).toEqual(Object.keys(CAPS).sort());
  });

  it.each(TABLE)('%s of %j counts in %s and stops at %i a %s', async (...row) => {
    const [cap, ids, bucket, limit, window, code] = row;
    const length = window === 'hour' ? HOUR : DAY;
    const start = window === 'hour' ? TEST_EPOCH + 5 * HOUR : TEST_EPOCH;
    expect(bucketName(cap, ...ids)).toBe(bucket);
    await setCounter(bucket, start, limit - 1);

    expect(await (await take(cap, ids)).json()).toEqual({ took: true });
    expect((await rowsOf(bucket))[0]).toMatchObject({ window_start: start, n: limit });
    const before = await dumpAll();
    const refused = await take(cap, ids);
    expect(await dumpAll()).toEqual(before);
    expect(log.requests[1]).toMatchObject({ q: expect.any(Number) as number, rw: 0 });
    if (code === null) {
      expect([refused.status, await refused.json()]).toEqual([200, { took: false }]);
    } else {
      const seconds = Math.ceil((start + length - NOW) / 1_000);
      expect(seconds).toBeGreaterThanOrEqual(1);
      expect(refused.headers.get('retry-after')).toBe(String(seconds));
      expect(await problemOf(refused)).toEqual([429, code]);
    }

    // A millisecond before the window ends it is still refused, and at its end it starts again.
    moveTo(start + length - 1);
    const last = await take(cap, ids);
    if (code !== null) expect([last.status, last.headers.get('retry-after')]).toEqual([429, '1']);
    moveTo(start + length);
    expect(await (await take(cap, ids)).json()).toEqual({ took: true });
    expect((await rowsOf(bucket))[1]).toEqual({
      window_start: start + length,
      n: 1,
      expires_at: start + 2 * length,
    });
  });

  it('are counted apart for each id', async () => {
    await setCounter('fresh:apart', TEST_EPOCH, 30);
    expect((await take('fresh', ['apart'])).status).toBe(429);
    expect((await take('fresh', ['other'])).status).toBe(200);
  });

  it('take the daily reset emails from the settings', async () => {
    given({ capResetDay: 2 });
    moveTo(TEST_EPOCH + 50 * DAY);
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await take('reset_all', [])).status);
    expect(statuses).toEqual([200, 200, 429]);
  });

  it('are multiplied by CAP_SCALE', async () => {
    given({ capScale: 100 });
    await setCounter('bootstrap:scaled:g1', TEST_EPOCH, 299);
    expect((await take('bootstrap', ['scaled', 'g1'])).status).toBe(200);
    expect((await take('bootstrap', ['scaled', 'g1'])).status).toBe(429);
  });

  it.each<[string, Partial<Config>, CapName]>([
    ['the scale is 0', { capScale: 0 }, 'join'],
    ['the reset emails are 0', { capResetDay: 0 }, 'reset_all'],
  ])('refuse the first call too, without a query, when %s', async (_name, config, cap) => {
    given(config);
    // A day of its own, so that no earlier call of the window is counted.
    moveTo(TEST_EPOCH + 60 * DAY);
    const before = await dumpAll();
    const queries = async (listed: CapName): Promise<number | undefined> => {
      expect((await take(listed, ['off'])).status).toBe(429);
      return log.requests.at(-1)?.q;
    };
    await queries(cap);
    expect(await queries(cap)).toBe(0);
    expect(await dumpAll()).toEqual(before);
  });

  it('cannot be taken by a route that does not list them', async () => {
    const response = await take('join', ['g1'], ['join_fail']);
    expect(await problemOf(response)).toEqual([500, 'internal', { rid: '' }]);
    expect(log.errors).toMatchObject([{ code: 'cap_not_listed' }]);
  });
});

describe('the rows a device reads in a day', () => {
  const READS: RouteDef[] = [
    defineRoute({
      method: 'GET',
      path: '/api/probe/reads',
      auth: 'device',
      body: null,
      limits: [],
      schema: null,
      handler: (ctx) => {
        requireRowBudget(ctx);
        addRowsRead(ctx, 7);
        addRowsRead(ctx, 0);
        return Promise.resolve(reply(ctx, { ok: true }));
      },
    }),
  ];
  const read = (cookie: string): Promise<Response> =>
    callRoutes(READS, '/api/probe/reads', { cookie });

  /** The rows counted for a device. */
  const countOf = (id: string): Promise<unknown> =>
    env.LEDGER.prepare('SELECT rows_day, rows_n FROM devices WHERE id = ?1').bind(id).first();

  it('stop at 50,000 for a guest and at 100,000 for an account, until the next day', async () => {
    const day = utcDay(NOW);
    for (const [options, most] of [
      [{}, 50_000],
      [{ account: await makeAccount() }, 100_000],
    ] as const) {
      const made = { ...options, rowsDay: day, lastSeenAt: NOW };
      const under = await makeDevice({ ...made, rowsN: most - 1 });
      expect((await read(under.cookie)).status).toBe(200);
      expect(await countOf(under.id)).toEqual({ rows_day: day, rows_n: most + 6 });
      const over = await makeDevice({ ...made, rowsN: most });
      const refused = await read(over.cookie);
      expect(refused.headers.get('retry-after')).toBe(
        String(Math.ceil((TEST_EPOCH + DAY - NOW) / 1_000)),
      );
      expect(await problemOf(refused)).toEqual([429, 'daily_cap']);
      expect(await countOf(over.id)).toEqual({ rows_day: day, rows_n: most });
      moveTo(TEST_EPOCH + DAY);
      expect((await read(over.cookie)).status).toBe(200);
      expect(await countOf(over.id)).toEqual({ rows_day: '2026-10-16', rows_n: 7 });
      moveTo(NOW);
    }
  });

  it('are multiplied by CAP_SCALE as well', async () => {
    given({ capScale: 2 });
    const { cookie } = await makeDevice({ rowsDay: utcDay(NOW), rowsN: 99_999, lastSeenAt: NOW });
    expect((await read(cookie)).status).toBe(200);
    expect((await read(cookie)).status).toBe(429);
  });
});

describe('days', () => {
  it('start at midnight UTC', () => {
    expect(utcDay(TEST_EPOCH - 1)).toBe('2026-10-14');
    expect(utcDay(TEST_EPOCH)).toBe('2026-10-15');
    expect(nextUtcDay(TEST_EPOCH)).toBe(TEST_EPOCH + DAY);
    expect(nextUtcDay(TEST_EPOCH + DAY - 1)).toBe(TEST_EPOCH + DAY);
  });
});
