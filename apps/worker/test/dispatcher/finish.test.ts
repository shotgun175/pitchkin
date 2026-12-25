import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DbError } from '../../src/db/errors';
import { overrideDeps } from '../../src/deps';
import { BACKOFF_MS } from '../../src/jobs/lease';
import type { JobDef, JobResult } from '../../src/jobs/types';
import { InternalError } from '../../src/write/internal';
import { ledger } from '../helpers/db';
import {
  fakeJob,
  HOUR,
  jobsOf,
  leaseAt,
  MINUTE,
  queue,
  QUIET,
  runAt,
  waiting,
} from '../helpers/jobs';
import { emptyLedger, rowsOf } from '../helpers/signin';

const DAY = '2026-10-15';
const ALERT = `owner_alert:job_failed:${DAY}`;

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.batch([
    env.LEDGER.prepare('DELETE FROM usage_daily'),
    env.LEDGER.prepare("DELETE FROM meta WHERE key = 'mark'"),
  ]);
});
afterEach(() => overrideDeps(null));

/** A write that shows, and may happen only once. */
const MARK = { sql: "INSERT INTO meta (key, value) VALUES ('mark', 'x')", params: [] };
const marked = async (): Promise<boolean> =>
  (await rowsOf('meta')).some(({ key }) => key === 'mark');
/** A job that gives a result and a write. */
const gives = (result: JobResult, o: Partial<JobDef> = {}): JobDef =>
  fakeJob('a', () => Promise.resolve({ result, writes: [MARK] }), o);
const failing = fakeJob('a', { r: 'retry', code: 'google_down' });
/** How often a job ended for good today. */
const ended = async (): Promise<unknown> =>
  (await rowsOf('usage_daily')).find(({ metric }) => metric === 'job_failed')?.['value'];

describe('the end of a job', () => {
  it('deletes a job that is done, in one batch with its writes', async () => {
    await queue({ id: 'a:1', kind: 'a' });
    expect((await runAt(QUIET, jobsOf(gives({ r: 'done' })))).outcomes).toEqual(['done']);
    expect([await waiting(), await marked()]).toEqual([{}, true]);
  });

  it('sets the next time and the next payload of one that goes on, and starts its count anew', async () => {
    await queue({ id: 'a:1', kind: 'a', attempts: 3, payload: { at: 1 } });
    await env.LEDGER.prepare("UPDATE jobs SET last_error = 'db_other'").run();
    const again = gives({ r: 'again', dueAt: QUIET + 5, payload: '{"at":2}' });
    expect((await runAt(QUIET, jobsOf(again))).outcomes).toEqual(['again']);
    expect(await rowsOf('jobs')).toMatchObject([
      { due_at: QUIET + 5, payload: '{"at":2}', attempts: 0, last_error: null, locked_until: null },
    ]);
    expect(await marked()).toBe(true);
  });

  it('waits longer after each failure, keeps the payload, and ends after the fifth', async () => {
    // From here no try falls in a minute of seeding.
    let now = TEST_EPOCH + 10 * MINUTE;
    await queue({ id: 'a:1', kind: 'a', payload: { at: 1 }, due_at: now });
    const waits: number[] = [];
    for (let i = 1; i <= 4; i += 1) {
      expect((await runAt(now, jobsOf(failing))).outcomes).toEqual(['retry']);
      const [row] = await rowsOf('jobs');
      expect(row).toMatchObject({
        attempts: i,
        last_error: 'google_down',
        locked_until: null,
        payload: '{"at":1}',
      });
      waits.push(Number(row?.['due_at']) - now);
      now = Number(row?.['due_at']);
    }
    expect(waits).toEqual([MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR]);
    expect(BACKOFF_MS).toEqual([...waits, 12 * HOUR]);
    expect(await ended()).toBeUndefined();
    const { log, outcomes } = await runAt(now, jobsOf(failing));
    expect(outcomes).toEqual(['final']);
    expect(log.errors).toMatchObject([{ code: 'google_down' }]);
    expect(await waiting()).toEqual({
      [ALERT]: {
        due_at: now,
        attempts: 0,
        last_error: null,
        payload: JSON.stringify({ m: 'job_failed', at: now }),
      },
    });
    expect(await ended()).toBe(1);
  });

  it('raises one alert a day, however many jobs end', async () => {
    const final = jobsOf(fakeJob('a', { r: 'final', code: 'google_refused' }));
    await queue({ id: 'a:1', kind: 'a' }, { id: 'a:2', kind: 'a' });
    expect((await runAt(QUIET, final)).outcomes).toEqual(['final', 'final']);
    expect(Object.keys(await waiting())).toEqual([ALERT]);
    expect(await ended()).toBe(2);
  });

  it('writes the last words of a job after its row is gone, so that they may queue it anew', async () => {
    const last: JobDef['last'] = (job, code) =>
      Promise.resolve([
        {
          sql: HOT_STATEMENTS.upsertJobs,
          params: [
            JSON.stringify([{ id: job.id, kind: 'a', due_at: 9e12, payload: code, created_at: 1 }]),
          ],
        },
      ]);
    await queue({ id: 'a:1', kind: 'a', attempts: 4 });
    await runAt(QUIET, jobsOf({ ...failing, last }));
    expect(await waiting()).toMatchObject({
      'a:1': { due_at: 9e12, attempts: 0, payload: 'google_down' },
      [ALERT]: {},
    });
  });

  it('keeps a job whose last words fail, for half a day', async () => {
    const last = (): Promise<never> => Promise.reject(new DbError('other'));
    await queue({ id: 'a:1', kind: 'a', attempts: 4 });
    expect((await runAt(QUIET, jobsOf({ ...failing, last }))).outcomes).toEqual(['retry']);
    expect(await waiting()).toMatchObject({ 'a:1': { due_at: QUIET + 12 * HOUR, attempts: 5 } });
  });

  it('stores a code of a fixed list for what was thrown, never its words', async () => {
    const throws: [unknown, string][] = [
      [new Error('SENTINEL'), 'job_threw'],
      [Object.assign(new Error('SENTINEL'), { code: 'SENTINEL' }), 'job_threw'],
      ['SENTINEL', 'job_threw'],
      [new DbError('quota'), 'db_quota'],
      [new InternalError('state_misfit'), 'state_misfit'],
    ];
    for (const [error, code] of throws) {
      await emptyLedger();
      await queue({ id: 'a:1', kind: 'a' });
      const { log, outcomes } = await runAt(
        QUIET,
        jobsOf(fakeJob('a', () => Promise.reject(error))),
      );
      expect(outcomes).toEqual(['retry']);
      expect(await waiting()).toMatchObject({ 'a:1': { last_error: code, attempts: 1 } });
      expect(JSON.stringify([log.errors, log.runs])).not.toContain('SENTINEL');
      expect(log.errors).toHaveLength(1);
    }
  });

  it('counts a write that fails as a failure, and keeps none of the batch', async () => {
    const twice = fakeJob('a', () =>
      Promise.resolve({ result: { r: 'done' }, writes: [MARK, MARK] }),
    );
    await queue({ id: 'a:1', kind: 'a' });
    expect((await runAt(QUIET, jobsOf(twice))).outcomes).toEqual(['retry']);
    expect(await waiting()).toMatchObject({ 'a:1': { attempts: 1, last_error: 'db_unique' } });
    expect(await marked()).toBe(false);
  });

  it('ends a job that no part of the Worker knows', async () => {
    await queue({ id: 'b:1', kind: 'b' });
    const { outcomes, log } = await runAt(QUIET, jobsOf(failing));
    expect(outcomes).toEqual(['final']);
    expect(log.errors).toMatchObject([{ code: 'kind_unknown' }]);
    expect(Object.keys(await waiting())).toEqual([ALERT]);
  });

  it('runs a job by its id before its kind', async () => {
    const mine = fakeJob('sweep', { r: 'again', dueAt: 9e12, payload: null });
    await queue({ id: 'sweep:x', kind: 'sweep' });
    const defs = new Map([['sweep:x', mine]]);
    expect((await runAt(QUIET, defs)).outcomes).toEqual(['again']);
  });
});

describe('a run that is too late', () => {
  /** Runs a job, with something else happening while it works. */
  const during = async (result: JobResult, work: () => Promise<unknown>): Promise<string[]> => {
    const def = fakeJob('a', async () => {
      await work();
      return { result, writes: [MARK] };
    });
    return [...(await runAt(QUIET, jobsOf(def))).outcomes];
  };
  const results: JobResult[] = [
    { r: 'done' },
    { r: 'again', dueAt: 5, payload: null },
    { r: 'retry', code: 'google_down' },
    { r: 'final', code: 'google_refused' },
  ];

  it.each(results)('changes nothing when another run has the job by then: $r', async (result) => {
    await queue({ id: 'a:1', kind: 'a' });
    let before: unknown;
    const outcome = await during(result, async () => {
      await leaseAt(QUIET + 2 * MINUTE + 1);
      before = await rowsOf('jobs');
    });
    expect([outcome, await marked()]).toEqual([['stale'], false]);
    expect(await rowsOf('jobs')).toEqual(before);
  });

  it.each(results)('changes nothing when the job was canceled meanwhile: $r', async (result) => {
    await queue({ id: 'a:1', kind: 'a' });
    const cancel = (): Promise<unknown> => ledger().run(HOT_STATEMENTS.deleteJobs, '["a:1"]');
    expect([await during(result, cancel), await marked()]).toEqual([['stale'], false]);
    expect(await waiting()).toEqual({});
  });

  it.each(results)('leaves a job that a write queued again meanwhile: $r', async (result) => {
    await queue({ id: 'a:1', kind: 'a' });
    const job = { id: 'a:1', kind: 'a', due_at: QUIET + 7, payload: '{"new":1}', created_at: 1 };
    const outcome = await during(result, () =>
      ledger().run(HOT_STATEMENTS.upsertJobs, JSON.stringify([job])),
    );
    expect([outcome, await marked()]).toEqual([['stale'], false]);
    expect(await waiting()).toMatchObject({ 'a:1': { due_at: QUIET + 7, payload: '{"new":1}' } });
  });
});
