import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import worker from '../../src/index';
import type { JobDef } from '../../src/jobs/types';
import { Usage } from '../../src/mw/usage';
import { d1Db } from '../../src/ports/db';
import { dumpAll } from '../helpers/db';
import { memoryLogger, recordingDb } from '../helpers/fakes';
import { fakeJob, jobsOf, leaseAt, MINUTE, queue, QUIET, runAt, waiting } from '../helpers/jobs';
import { emptyLedger, rowsOf, withDb } from '../helpers/signin';
import { makeAccount } from '../helpers/world';

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.prepare('DELETE FROM usage_daily').run();
});
afterEach(() => overrideDeps(null));

/** Jobs that note who ran them. */
function noted(...kinds: string[]): { defs: ReadonlyMap<string, JobDef>; ran: string[] } {
  const ran: string[] = [];
  const defs = kinds.map((kind) =>
    fakeJob(kind, (job) => {
      ran.push(job.id);
      return Promise.resolve({ result: { r: 'done' }, writes: [] });
    }),
  );
  return { defs: jobsOf(...defs), ran };
}

describe('a run of the dispatcher', () => {
  it('takes 7 light jobs and 1 heavy one, by priority and then by age, and the heavy one last', async () => {
    const { defs, ran } = noted('notify', 'alert', 'owner_alert', 'bulk');
    await queue(
      { id: 'bulk:young', kind: 'bulk', due_at: 7 },
      { id: 'bulk:old', kind: 'bulk', due_at: 1 },
      ...[6, 5, 4, 3, 2].map((n) => ({ id: `notify:${n}`, kind: 'notify', due_at: n })),
      ...[8, 9].map((n) => ({ id: `owner_alert:${n}`, kind: 'owner_alert', due_at: n })),
      ...[12, 11].map((n) => ({ id: `alert:${n}`, kind: 'alert', due_at: n })),
    );
    const line = await runAt(QUIET, defs);
    expect(ran).toEqual([
      ...['alert:11', 'alert:12', 'owner_alert:8', 'owner_alert:9'],
      ...['notify:2', 'notify:3', 'notify:4', 'bulk:old'],
    ]);
    expect(line).toMatchObject({
      t: 'cron',
      jobs: [
        ...['alert', 'alert', 'owner_alert', 'owner_alert'],
        ...['notify', 'notify', 'notify', 'bulk'],
      ],
      outcomes: Array.from({ length: 8 }, () => 'done'),
    });
    expect(Object.keys(await waiting()).sort()).toEqual(['bulk:young', 'notify:5', 'notify:6']);
    await runAt(QUIET + MINUTE, defs);
    expect(await waiting()).toEqual({});
  });

  it('serves an account that had its turn after one that waits since, however old its alerts', async () => {
    const { defs, ran } = noted('alert');
    const [served, waits] = [await makeAccount(), await makeAccount()];
    await env.LEDGER.prepare('UPDATE accounts SET alerted_at = ?2 WHERE id = ?1')
      .bind(served, QUIET)
      .run();
    await queue(
      { id: 'alert:old', kind: 'alert', ref_id: served, due_at: 1 },
      { id: 'alert:new', kind: 'alert', ref_id: waits, due_at: QUIET - 5 },
    );
    await runAt(QUIET, defs);
    expect(ran).toEqual(['alert:new', 'alert:old']);
  });

  it('serves an alert that was tried after the others, however long it waits', async () => {
    const { defs, ran } = noted('alert');
    await queue(
      { id: 'alert:old', kind: 'alert', due_at: 1 },
      { id: 'alert:new', kind: 'alert', due_at: 2 },
    );
    await env.LEDGER.prepare("UPDATE jobs SET rank = 3 WHERE id = 'alert:old'").run();
    await runAt(QUIET, defs);
    expect(ran).toEqual(['alert:new', 'alert:old']);
  });

  it('shares no job with another run at the same time', async () => {
    const { defs, ran } = noted('alert');
    await queue(...Array.from({ length: 9 }, (_, i) => ({ id: `alert:${i}`, kind: 'alert' })));
    await Promise.all([runAt(QUIET, defs), runAt(QUIET, defs)]);
    expect(ran.sort()).toEqual(Array.from({ length: 9 }, (_, i) => `alert:${i}`));
  });

  it('takes a job of a run that died once its 2 minutes are over', async () => {
    const { defs, ran } = noted('alert');
    await queue({ id: 'alert:1', kind: 'alert' });
    await leaseAt(QUIET);
    await runAt(QUIET + 2 * MINUTE, defs);
    expect(ran).toEqual([]);
    await runAt(QUIET + 2 * MINUTE + 1, defs);
    expect(ran).toEqual(['alert:1']);
  });

  it('writes nothing and asks twice when there is nothing to do', async () => {
    await runAt(QUIET);
    const before = await dumpAll();
    const db = recordingDb(d1Db(env.LEDGER));
    const { log, usage, ...line } = await runAt(QUIET, undefined, withDb(db));
    expect(db.calls.map((call) => call.map(({ sql }) => sql))).toEqual([
      [HOT_STATEMENTS.alertWalk, HOT_STATEMENTS.leaseJobs],
      [HOT_STATEMENTS.noteRun],
    ]);
    expect(await dumpAll()).toEqual(before);
    expect(line).toMatchObject({ jobs: [], outcomes: [], pushes: 0, q: 3, rw: 0, ext: 0 });
    expect(log.runs).toEqual([line]);
    // The next flush of the isolate stores what it cost.
    expect(usage.take()).toMatchObject({ requests: 1, d1_queries: 3 });
  });

  it('stores what it cost when it did something', async () => {
    await queue({ id: 'alert:1', kind: 'alert' });
    const { log, usage, ...line } = await runAt(QUIET, noted('alert').defs);
    const stored = Object.fromEntries(
      (await rowsOf('usage_daily')).map(({ metric, value }) => [metric, value]),
    );
    expect(stored).toMatchObject({ requests: 1 });
    // The flush counts itself for the next one.
    expect(line.q).toBe(Number(stored['d1_queries']) + Number(usage.take()['d1_queries']));
    expect(log.runs).toEqual([line]);
  });

  it('does nothing while the ledger is being worked on', async () => {
    await queue({ id: 'alert:1', kind: 'alert' });
    const db = recordingDb(d1Db(env.LEDGER));
    const config = { ...parseConfig(env), maintenance: true };
    const line = await runAt(QUIET, noted('alert').defs, { env: config, ...withDb(db) });
    expect([db.calls, line.jobs]).toEqual([[], []]);
  });

  it('does nothing on a ledger of another environment, and says so', async () => {
    await queue({ id: 'alert:1', kind: 'alert' });
    const before = await dumpAll();
    const config = { ...parseConfig(env), environment: 'staging', firebaseApiKey: 'key' };
    const { log, jobs } = await runAt(QUIET, noted('alert').defs, { env: config });
    expect(jobs).toEqual([]);
    expect(log.errors).toMatchObject([{ code: 'misconfigured' }]);
    expect(await dumpAll()).toEqual(before);
  });

  it('is what the cron trigger starts', async () => {
    const [log, usage] = [memoryLogger(), new Usage()];
    overrideDeps({ clock: testClock(QUIET), log, usage });
    await queue({ id: 'x:1', kind: 'x' });
    await worker.scheduled(createScheduledController(), env as Env);
    expect(log.runs).toMatchObject([{ jobs: ['x'], outcomes: ['final'] }]);
  });
});
