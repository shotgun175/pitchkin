import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import { freshRunCovers, RunBudget } from '../../src/jobs/budget';
import { JOBS } from '../../src/jobs/registry';
import type { JobDef } from '../../src/jobs/types';
import { d1Db } from '../../src/ports/db';
import { fakeJob, HOUR, jobsOf, queue, QUIET, runAt, waiting } from '../helpers/jobs';
import { fakeSender } from '../helpers/push';
import { emptyLedger, rowsOf } from '../helpers/signin';
import { makeAccount, makeDevice } from '../helpers/world';

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.batch([
    env.LEDGER.prepare('DELETE FROM usage_daily'),
    env.LEDGER.prepare("DELETE FROM meta WHERE key = 'write_budget_paused'"),
  ]);
});
afterEach(() => overrideDeps(null));

/** A job that asks the database some times. */
const asks = (kind: string, times: number, o: Partial<JobDef> = {}): JobDef =>
  fakeJob(
    kind,
    async (_job, { deps }) => {
      for (let i = 0; i < times; i += 1) await deps.db.first('SELECT 1 AS one');
      return { result: { r: 'done' }, writes: [] };
    },
    { worst: { queries: times, written: 0 }, ...o },
  );

/** The statement that writes some rows. */
const writesRows = (n: number): { sql: string; params: [number] } => ({
  sql: 'WITH RECURSIVE i (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM i WHERE n < ?1) INSERT INTO counters (bucket, window_start, expires_at, n) SELECT n, 1, 1, 1 FROM i',
  params: [n],
});

describe('the budget of a run', () => {
  it('starts no job that it may not cover, and gives it back with those behind it', async () => {
    await queue(
      { id: 'a:1', kind: 'a', due_at: 1 },
      { id: 'b:1', kind: 'b', due_at: 2, attempts: 3 },
      { id: 'a:2', kind: 'a', due_at: 3, attempts: 1 },
    );
    const defs = jobsOf(asks('a', 10), asks('b', 40));
    const line = await runAt(QUIET, defs);
    expect(line).toMatchObject({
      jobs: ['a', 'b', 'a'],
      outcomes: ['done', 'released', 'released'],
    });
    expect(await rowsOf('jobs')).toMatchObject([
      { id: 'b:1', attempts: 3, locked_until: null, due_at: 2 },
      { id: 'a:2', attempts: 1, locked_until: null, due_at: 3 },
    ]);
  });

  it('never passes 45 queries, and still ends the job that wanted more', async () => {
    await queue({ id: 'a:1', kind: 'a' });
    const line = await runAt(QUIET, jobsOf(asks('a', 60, { worst: { queries: 5, written: 0 } })));
    expect(line.outcomes).toEqual(['retry']);
    expect(line.q).toBeLessThanOrEqual(45);
    expect(await waiting()).toMatchObject({ 'a:1': { attempts: 1, last_error: 'query_budget' } });
    // Nothing is locked, and the run's costs are stored.
    expect(await rowsOf('jobs')).toMatchObject([{ locked_until: null }]);
    expect(await rowsOf('usage_daily')).not.toEqual([]);
  });

  it('leaves enough for all that ends a run, however much its jobs took', async () => {
    const account = await makeAccount();
    await makeDevice({ account, endpoint: 'https://web.push.apple.com/1' });
    await queue(
      {
        id: `alert:${account}:1`,
        kind: 'alert',
        ref_id: account,
        payload: { e: 'device.signin', l: 'x' },
      },
      { id: 'a:1', kind: 'a', due_at: 1 },
      { id: 'b:1', kind: 'b', due_at: 2 },
    );
    await env.LEDGER.prepare(
      "INSERT INTO usage_daily (day, metric, value) VALUES ('2026-10-15', 'd1_rows_read', 2500000)",
    ).run();
    // It asks until it may no more, and ends with as many statements as the end of a job may have.
    const greedy = fakeJob('a', async (_job, { deps }) => {
      while (deps.db.left > 0) await deps.db.first('SELECT 1 AS one');
      const one = { sql: 'SELECT 1 AS one', params: [] };
      return { result: { r: 'done' }, writes: [one, one, one, one] };
    });
    const push = fakeSender();
    const line = await runAt(
      QUIET,
      new Map([
        ...JOBS,
        ...jobsOf(greedy, fakeJob('b', { r: 'done' }, { worst: { queries: 40, written: 0 } })),
      ]),
      { push },
    );
    expect(line).toMatchObject({ jobs: ['alert', 'a', 'b'], q: 44, ext: 1 });
    // It gave back the last one, noted the turn, stored its costs and told the owner of them.
    expect(line.outcomes).toEqual(['done', 'done', 'released']);
    expect(await rowsOf('accounts')).toMatchObject([{ alerted_at: QUIET + 60_000 }]);
    expect(Object.keys(await waiting())).toContain('owner_alert:d1_rows_read:2026-10-15');
    expect(line.log.errors).toEqual([]);
  });

  it('counts a call to another service like a query', () => {
    const db = new CountingDb(d1Db(env.LEDGER));
    const budget = new RunBudget(db, 5);
    expect(budget.queriesLeft()).toBe(45);
    budget.takeFetch();
    budget.takeFetch(4);
    expect([budget.queriesLeft(), db.left]).toEqual([40, 40]);
    expect(() => budget.takeFetch(41)).toThrow('query_budget');
    budget.takePush();
    expect([budget.queriesLeft(), budget.pushesLeft]).toEqual([39, 4]);
    for (let i = 0; i < 4; i += 1) budget.takePush();
    expect(() => budget.takePush()).toThrow('query_budget');
  });

  it('starts nothing more after 2,000 rows written', async () => {
    const heavy = fakeJob(
      'a',
      () => Promise.resolve({ result: { r: 'done' }, writes: [writesRows(1_960)] }),
      { worst: { queries: 1, written: 1_900 } },
    );
    await queue({ id: 'a:1', kind: 'a', due_at: 1 }, { id: 'b:1', kind: 'b', due_at: 2 });
    const line = await runAt(QUIET, jobsOf(heavy, fakeJob('b')));
    expect(line.outcomes).toEqual(['done', 'released']);
  });

  it('starts no job that sends when no message is left to send', async () => {
    const sends = fakeJob(
      'a',
      (_job, { budget }) => {
        while (budget.pushesLeft > 0) budget.takePush();
        return Promise.resolve({ result: { r: 'done' }, writes: [] });
      },
      { sends: true },
    );
    // What sends nothing goes on behind it.
    await queue(
      { id: 'a:1', kind: 'a', due_at: 1 },
      { id: 'a:2', kind: 'a', due_at: 2, attempts: 1 },
      { id: 'b:1', kind: 'b', due_at: 3 },
      { id: 'a:3', kind: 'a', due_at: 4 },
      { id: 'b:2', kind: 'b', due_at: 5 },
    );
    const line = await runAt(QUIET, jobsOf(sends, fakeJob('b')));
    const outcomes = ['done', 'released', 'done', 'released', 'done'];
    expect(line).toMatchObject({ outcomes, pushes: 5, ext: 5 });
    expect(await rowsOf('jobs')).toMatchObject([
      { id: 'a:2', attempts: 1, locked_until: null, due_at: 2 },
      { id: 'a:3', attempts: 0, locked_until: null, due_at: 4 },
    ]);
  });

  it('lets every job of the Worker start in a run that has done nothing yet', () => {
    const never = [...JOBS.values()].filter((def) => !freshRunCovers(def));
    expect(never.map(({ kind }) => kind)).toEqual([]);
    const over = { worst: { queries: 40, written: 0 } };
    expect(freshRunCovers(fakeJob('x', undefined, over))).toBe(false);
    expect(freshRunCovers(fakeJob('x', undefined, { worst: { queries: 1, written: 2_000 } }))).toBe(
      false,
    );
  });
});

describe('the rows of a day', () => {
  /** Says how many rows were written or read today. */
  const used = (n: number, metric = 'd1_rows_written'): Promise<unknown> =>
    env.LEDGER.prepare(
      "INSERT INTO usage_daily (day, metric, value) VALUES ('2026-10-15', ?2, ?1) ON CONFLICT DO UPDATE SET value = excluded.value",
    )
      .bind(n, metric)
      .run();
  const paused = async (): Promise<unknown> =>
    (await rowsOf('meta')).find(({ key }) => key === 'write_budget_paused')?.['value'];
  const defs = jobsOf(
    fakeJob('purge_group', { r: 'done' }, { pausable: true, heavy: true }),
    fakeJob('alert'),
  );

  it.each([
    ['written', 'd1_rows_written', 50_000],
    ['read', 'd1_rows_read', 2_500_000],
  ])('hold back what can wait above half of those %s', async (_name, metric, half) => {
    await queue(
      { id: 'purge_group:g', kind: 'purge_group', payload: { at: 1 } },
      { id: 'alert:1', kind: 'alert' },
    );
    await used(half + 1, metric);
    const line = await runAt(QUIET, defs);
    expect(line).toMatchObject({ jobs: ['alert', 'purge_group'], outcomes: ['done', 'paused'] });
    const { 'purge_group:g': purge } = await waiting();
    expect(purge).toEqual({
      due_at: QUIET + HOUR,
      attempts: 0,
      last_error: null,
      payload: '{"at":1}',
    });
    expect(await paused()).toBe('1');
  });

  it('let it go on at half and below, and forget that it waited', async () => {
    await env.LEDGER.prepare("INSERT INTO meta VALUES ('write_budget_paused', '1')").run();
    await used(50_000);
    await used(2_500_000, 'd1_rows_read');
    await queue({ id: 'purge_group:g', kind: 'purge_group' });
    expect((await runAt(QUIET, defs)).outcomes).toEqual(['done']);
    expect(await paused()).toBeUndefined();
  });

  it('give every job back that is not done when they cannot be read', async () => {
    await queue(
      { id: 'alert:1', kind: 'alert' },
      { id: 'purge_group:g', kind: 'purge_group', due_at: 7, attempts: 2 },
    );
    const inner = d1Db(env.LEDGER);
    const db = new CountingDb({
      ...inner,
      run: (sql, ...params) =>
        sql === HOT_STATEMENTS.dayRows
          ? Promise.reject(new Error('gone'))
          : inner.run(sql, ...params),
    });
    const line = await runAt(QUIET, defs, { db });
    expect(line.outcomes).toEqual(['done', 'released']);
    expect(await rowsOf('jobs')).toMatchObject([
      { id: 'purge_group:g', due_at: 7, attempts: 2, locked_until: null },
    ]);
    expect(line.log.errors).toHaveLength(1);
  });

  it('are read once in a run, and only when something can wait', async () => {
    const reads = async (...kinds: string[]): Promise<number> => {
      await queue(...kinds.map((kind, i) => ({ id: `${kind}:${i}`, kind })));
      const asked: string[] = [];
      const inner = d1Db(env.LEDGER);
      const db = new CountingDb({
        ...inner,
        run: (sql, ...params) => (asked.push(sql), inner.run(sql, ...params)),
      });
      const three = ['a', 'b', 'c'].map((k) => fakeJob(k, { r: 'done' }, { pausable: k !== 'c' }));
      await runAt(QUIET, jobsOf(...three), { db });
      return asked.filter((sql) => sql === HOT_STATEMENTS.dayRows).length;
    };
    expect([await reads('a', 'b', 'c'), await reads('c')]).toEqual([1, 0]);
  });
});
