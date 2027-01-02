import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { version } from '../../../../package.json';
import { BUDGETS } from '../../src/budgets';
import { DbError } from '../../src/db/errors';
import { overrideDeps, type Deps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { ownerAlertStmt } from '../../src/jobs/thresholds';
import { d1Db, type Db } from '../../src/ports/db';
import { dumpAll, ledger } from '../helpers/db';
import { memoryLogger } from '../helpers/fakes';
import { fakeJob, HOUR, jobsOf, MINUTE, queue, QUIET, runAt } from '../helpers/jobs';
import { call } from '../helpers/request';
import { rowsOf, withDb } from '../helpers/signin';

let log = memoryLogger();

/** Replaces some parts of the Worker beside the fixed time and the log. */
function given(partial: Partial<Deps> = {}): void {
  overrideDeps({ log, clock: testClock(QUIET), ...partial });
}
beforeEach(async () => {
  log = memoryLogger();
  given();
  await env.LEDGER.batch([
    env.LEDGER.prepare('DELETE FROM jobs'),
    env.LEDGER.prepare("DELETE FROM meta WHERE key IN ('last_run', 'alert_walk')"),
  ]);
});
afterEach(() => overrideDeps(null));

const CALM = {
  ok: true,
  version,
  build: 'unset',
  schema_version: env.LEDGER_MIGRATIONS.length,
  env: 'ok',
  lag_s: 0,
  maintenance: false,
  alert_open: false,
};

/** What the route answers at a time. */
async function healthAt(now: number, partial: Partial<Deps> = {}): Promise<object> {
  given({ clock: testClock(now), ...partial });
  const response = await call('/api/health');
  expect(response.status).toBe(200);
  return response.json();
}
/** Has another run hold every job, one that died and whose leases are not over. */
const holdAll = (): Promise<unknown> =>
  env.LEDGER.prepare('UPDATE jobs SET locked_until = 9000000000000').run();
/** Settings as they are while the ledger is worked on. */
const frozen = (): Partial<Deps> => ({ env: { ...parseConfig(env), maintenance: true } });
/** The row that the last run left. */
const lastRun = async (): Promise<unknown> =>
  (await rowsOf('meta')).find(({ key }) => key === 'last_run')?.['value'];

describe('GET /api/health', () => {
  it('answers these fields and nothing else', async () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(await healthAt(QUIET)).toEqual(CALM);
    await runAt(QUIET);
    expect(await healthAt(QUIET)).toEqual(CALM);
  });

  it('tells how late the oldest due job is, in whole seconds, and names no job', async () => {
    await queue({ id: 'SENTINEL-later', kind: 'sweep', due_at: QUIET + 1 });
    await holdAll();
    await runAt(QUIET);
    expect(await healthAt(QUIET)).toEqual(CALM);
    await queue(
      { id: 'SENTINEL-late', kind: 'sweep', due_at: QUIET - 61_999, group_id: 'SENTINEL' },
      { id: 'SENTINEL-less', kind: 'sweep', due_at: QUIET - 5_000 },
      // Groups are erased one after the other, so many of them may wait for long.
      { id: 'SENTINEL-group', kind: 'purge_group', due_at: QUIET - 9_000_000 },
    );
    await holdAll();
    await runAt(QUIET);
    const answer = await healthAt(QUIET);
    expect(answer).toEqual({ ...CALM, lag_s: 61 });
    expect(JSON.stringify(answer)).not.toContain('SENTINEL');
    // It goes on by itself until the next run.
    expect(await healthAt(QUIET + 59_000)).toEqual({ ...CALM, lag_s: 120 });
  });

  it('tells that runs stopped, though nothing was waiting', async () => {
    await runAt(QUIET);
    for (const [minutes, lag] of [
      [1, 0],
      [5, 0],
      [6, 60],
      [20, 900],
      [21, 960],
    ] as const)
      expect(await healthAt(QUIET + minutes * MINUTE)).toEqual({ ...CALM, lag_s: lag });
  });

  it('is calm for as long as runs go on, and those that find nothing seldom write', async () => {
    const wrote: number[] = [];
    for (let minute = 0; minute < 20; minute += 1) {
      const now = QUIET + minute * MINUTE;
      // The runtime is not exact about the minute.
      const { rw, jobs } = await runAt(now + ((minute * 7) % 3) * 1_000);
      expect(jobs).toEqual([]);
      if (rw > 0) wrote.push(minute);
      expect(await healthAt(now + 59_000)).toEqual(CALM);
    }
    expect(wrote).toEqual([0, 5, 10, 15]);
  });

  it('tells that runs do not catch up', async () => {
    const jobs = Array.from({ length: 30 }, (_, i) => ({ id: `a:${i}`, kind: 'a' }));
    await queue(...jobs.map((job, i) => ({ ...job, due_at: QUIET - 20 * MINUTE + i * MINUTE })));
    const lags: unknown[] = [];
    for (let minute = 0; minute < 5; minute += 1) {
      const now = QUIET + minute * MINUTE;
      await runAt(now, jobsOf(fakeJob('a')));
      lags.push(((await healthAt(now)) as { lag_s: number }).lag_s / 60);
    }
    // Each run does seven, and one more is due each minute, until none waits.
    expect(lags).toEqual([13, 7, 1, 0, 0]);
  });

  it('tells that each run fails before it has done anything', async () => {
    await runAt(QUIET);
    const inner = d1Db(env.LEDGER);
    const broken: Db = {
      ...inner,
      batch: (stmts) =>
        stmts.some(({ sql }) => sql === HOT_STATEMENTS.leaseJobs)
          ? Promise.reject(new DbError('other'))
          : inner.batch(stmts),
    };
    for (let minute = 1; minute <= 20; minute += 1)
      await runAt(QUIET + minute * MINUTE, undefined, withDb(broken));
    expect(await healthAt(QUIET + 20 * MINUTE)).toEqual({ ...CALM, lag_s: 900 });
  });

  it('knows nothing before the first run ever, which leaves what it needs', async () => {
    await queue({ id: 'sweep:1', kind: 'sweep', due_at: 1 });
    expect(await lastRun()).toBeUndefined();
    expect(await healthAt(QUIET)).toEqual(CALM);
    await holdAll();
    await runAt(QUIET);
    expect(await healthAt(QUIET)).toEqual({ ...CALM, lag_s: Math.floor((QUIET - 1) / 1_000) });
  });

  it('is right again after the first run on an older database that was put back', async () => {
    await queue({ id: 'a:1', kind: 'a', due_at: QUIET - 49 * HOUR });
    await holdAll();
    await runAt(QUIET - 48 * HOUR);
    await env.LEDGER.prepare('DELETE FROM jobs').run();
    expect(await healthAt(QUIET)).toEqual({ ...CALM, lag_s: 49 * 3_600 });
    await runAt(QUIET);
    expect(await healthAt(QUIET)).toEqual(CALM);
  });

  it('says so while frozen, when nothing runs, and does not call that late', async () => {
    await queue({ id: 'a:1', kind: 'a', due_at: QUIET - HOUR });
    await holdAll();
    await runAt(QUIET);
    expect(await healthAt(QUIET + HOUR, frozen())).toEqual({ ...CALM, maintenance: true });
    await runAt(QUIET + HOUR, undefined, frozen());
    expect(await healthAt(QUIET + HOUR)).toEqual({ ...CALM, lag_s: 2 * 3_600 });
  });

  it.each([0, 100, 1_000])(
    'reads the same few rows with %i accounts whose alerts are due',
    async (accounts) => {
      const numbers = Array.from({ length: accounts }, (_, i) => i);
      const alerts = numbers.map((i) => ({ id: `alert:x${i}`, kind: 'alert', ref_id: `x${i}` }));
      for (let at = 0; at < accounts; at += 100) await queue(...alerts.slice(at, at + 100));
      // Alerts to the owner that were sent stay for a day, and one is open.
      for (let day = 0; day < Math.min(accounts, 40); day += 1)
        await ledger().batch([ownerAlertStmt('csp', QUIET - day * 24 * HOUR)]);
      await env.LEDGER.prepare(
        `UPDATE jobs SET due_at = 9000000000000, payload = json_set(payload, '$.s', 'sent') WHERE kind = 'owner_alert' AND id < 'owner_alert:csp:2026-10-15'`,
      ).run();
      await holdAll();
      await runAt(QUIET);
      // The first request of an isolate also checks the environment.
      await healthAt(QUIET);
      const before = await dumpAll();
      log = memoryLogger();
      given({ clock: testClock(QUIET) });
      await call('/api/health', { cookie: 'nonsense' });
      expect(await dumpAll()).toEqual(before);
      const [line] = log.requests;
      const { queries, read } = BUDGETS['GET /api/health#ok'] ?? {};
      expect(line).toMatchObject({ status: 200, q: queries, rw: 0 });
      expect(line?.rr).toBeLessThanOrEqual(read ?? 0);
      expect(read).toBeLessThanOrEqual(10);
      expect(await healthAt(QUIET)).toEqual({
        ...CALM,
        lag_s: accounts === 0 ? 0 : 60,
        alert_open: accounts > 0,
      });
    },
    60_000,
  );
});
