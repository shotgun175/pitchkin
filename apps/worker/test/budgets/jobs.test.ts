import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BUDGETS, MAX_QUERIES, type Budget } from '../../src/budgets';
import { overrideDeps, type Deps } from '../../src/deps';
import { JOB_END, RUN_END } from '../../src/jobs/budget';
import { JOBS } from '../../src/jobs/registry';
import type { JobDef } from '../../src/jobs/types';
import { apply } from '../helpers/apply';
import { MINUTE, queue, QUIET, runAt, type Ran } from '../helpers/jobs';
import { ANA, BO, CY, DAY, newId, run, shared } from '../helpers/join';
import { bill, op, puts } from '../helpers/plan';
import { addFile, fakeBlobs, grow, mentions, OVER } from '../helpers/purge';
import { fakeSender } from '../helpers/push';
import { emptyLedger } from '../helpers/signin';
import { makeAccount, makeDevice } from '../helpers/world';

// The first run of an isolate also checks the environment.
beforeAll(() => runAt());
beforeEach(async () => {
  await emptyLedger();
  await run('DELETE FROM usage_daily');
  await run(
    "DELETE FROM meta WHERE key IN ('last_run', 'alert_walk', 'owner_setup_done', 'deployed_at', 'refold_cursor', 'vapid_rotated_at')",
  );
});
afterEach(() => overrideDeps(null));

const NUMBERS = (n: number): string => JSON.stringify(Array.from({ length: n }, (_, i) => i + 1));
const endpoint = (name: string): string => `https://web.push.apple.com/${name}`;

/** An account with 20 phones that take messages. */
async function reachable(name: string, role: 'member' | 'owner' = 'member'): Promise<string> {
  const account = await makeAccount({ name, role });
  for (let i = 0; i < 20; i += 1)
    await makeDevice({
      account,
      endpoint: endpoint(`${name}-${i}`),
      lastSeenAt: QUIET - i,
      expiresAt: OVER + DAY,
    });
  return account;
}

/** The phones of 500 others, of whom an alert must read none. */
async function crowd(): Promise<void> {
  await run(
    "INSERT INTO accounts (id, display_name, created_at, updated_at) SELECT 'other-' || value, 'x', 1, 1 FROM json_each(?1)",
    NUMBERS(500),
  );
  await run(
    `INSERT INTO devices (id, secret_hash, kind, account_id, session_epoch, created_at, last_seen_at, expires_at)
    SELECT 'other-' || value, x'00', 'account', 'other-' || value, 1, 1, 1, ?1 FROM json_each(?2)`,
    OVER + DAY,
    NUMBERS(500),
  );
}

/** Queues the alert about a sign-in of an account. */
async function signedIn(account: string): Promise<void> {
  const payload = { e: 'device.signin', l: 'Safari on iPhone' };
  await queue({ id: `alert:${account}:1`, kind: 'alert', ref_id: account, payload });
}

const sweep = (name: string, now?: number): Promise<void> =>
  queue({ id: `sweep:${name}`, kind: 'sweep', due_at: (now ?? QUIET) - MINUTE });

/** Has a day in which every limit was passed that the owner is told about. */
const passAll = (day: string): Promise<unknown> =>
  run(
    `INSERT INTO usage_daily (day, metric, value) SELECT ?1, value, 9000000 FROM json_each(?2)`,
    day,
    JSON.stringify([
      'requests',
      'd1_rows_read',
      'd1_rows_written',
      'neurons',
      'push_auth_errors',
      'join',
      'join_fail',
      'recovery_fail',
      'signin_fail',
      'wa_counter_regression',
      'bad_origin',
      'csp',
    ]),
  );

/** A group with everything a purge deletes, more than one step takes of most of it. */
async function crowded(): Promise<Partial<Deps>> {
  const hold = fakeBlobs(0, 1, 2, 3);
  const { g, ana } = await shared();
  await grow(g, 1_200, 1_100);
  for (let i = 0; i < 24; i += 1) hold.hold(i % 4, g, await addFile(g, i % 4), 2);
  // The phones of 600 guests, who all have notices on and no other group.
  await run(
    `INSERT INTO devices (id, secret_hash, kind, session_epoch, created_at, last_seen_at, expires_at,
      push_endpoint, push_p256dh, push_auth)
    SELECT 'p' || value, x'00', 'guest', 0, 1, 1, ?1, 'https://web.push.apple.com/' || value, 'k', 'a'
    FROM json_each(?2)`,
    OVER + DAY,
    NUMBERS(600),
  );
  await run(
    `INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, created_at)
    SELECT 'p' || value, ?1, ?2, 1, 1 FROM json_each(?3)`,
    g,
    BO,
    NUMBERS(600),
  );
  await mentions(g, ana.account ?? '');
  await run(
    `INSERT INTO counters (bucket, window_start, n, expires_at)
    SELECT 'bootstrap:' || ?1 || ':' || value, 5, 1, ?2 FROM json_each(?3)`,
    g,
    OVER + DAY,
    NUMBERS(600),
  );
  await run(
    `INSERT INTO jobs (id, kind, due_at, group_id, created_at)
    SELECT 'later:' || value, 'later', ?2, ?1, 1 FROM json_each(?3)`,
    g,
    OVER + DAY,
    NUMBERS(600),
  );
  const { results } = await apply(ana, [op('group.delete', { g, b: 1 })]);
  expect(results.map(({ status }) => status)).toEqual([200]);
  return { blobs: hold.blobs };
}

/** A group of 1,000 bills, whose first four were changed 240 times each. */
async function edited(): Promise<Partial<Deps>> {
  const { g, ana } = await shared();
  const bills = [newId(), newId(), newId(), newId()];
  for (const e of bills)
    for (let from = 0; from < 240; from += 40) {
      const ops = Array.from({ length: 40 }, (_, i) =>
        puts(e, from + i, bill(e, [ANA, BO, CY], { tot: 500 + from + i }), { g }),
      );
      const { results } = await apply(ana, ops);
      expect(results.every(({ status }) => status === 200)).toBe(true);
    }
  const [first = ''] = bills;
  await run(
    `INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, updated_at, effect)
    SELECT group_id, 'z' || n.value, kind, rev, last_seq, last_op_id, created_seq, updated_at, effect
    FROM entities e, json_each(?3) AS n WHERE group_id = ?1 AND e.id = ?2`,
    g,
    first,
    NUMBERS(995),
  );
  // Every copy is worth what the bill is, which all of them add to the balances.
  await run(
    `UPDATE groups SET balances = (
      SELECT json_object('USD', json_group_object(seat, n)) FROM (
        SELECT seat.key AS seat, sum(seat.value) AS n
        FROM entities e, json_each(e.effect, '$.USD') AS seat WHERE e.group_id = ?1 GROUP BY 1))
    WHERE id = ?1`,
    g,
  );
  // The bills whose history is added up are the first ones.
  return { rng: { fill: (bytes) => bytes.fill(0) } };
}

/** What a scenario needs: the parts of the server, or the first of its runs. */
type Scene = {
  parts?: Partial<Deps>;
  from?: number;
  least: Partial<Pick<Ran, 'pushes' | 'ext' | 'rr' | 'rw'>>;
  /** How many jobs the first run takes. */
  jobs?: number;
};

/**
 * The most each job may have to do, by its scenario, and what the runs must have done so that their
 * figures say something. The figures are of whole runs, with the lease, the end of the job and the counts.
 */
const SCENES: Record<string, () => Promise<Scene>> = {
  'alert#twenty-phones': async () => {
    await crowd();
    await signedIn(await reachable('ana'));
    return { parts: { push: fakeSender() }, least: { pushes: 5 } };
  },
  'owner_alert#twenty-phones': async () => {
    await crowd();
    const owner = await reachable('ana', 'owner');
    await run("INSERT INTO meta (key, value) VALUES ('owner_setup_done', ?1)", owner);
    const payload = { m: 'csp', at: QUIET };
    await queue({ id: 'owner_alert:csp:2026-10-15', kind: 'owner_alert', payload });
    return { parts: { push: fakeSender() }, least: { pushes: 5 } };
  },
  'analytics#totals': async () => {
    await queue({ id: 'analytics:hourly', kind: 'analytics' });
    const totals = { requests: 9, rowsRead: 9, rowsWritten: 9 };
    return { parts: { analytics: { today: () => Promise.resolve(totals) } }, least: { ext: 1 } };
  },
  'purge_group#crowded': async () => ({ parts: await crowded(), from: OVER, least: { rw: 1_500 } }),
  'sweep:alerts#all-passed': async () => {
    const from = QUIET - 30 * MINUTE + DAY;
    await passAll('2026-10-15');
    await passAll('2026-10-16');
    await sweep('alerts', from);
    return { from, least: { rw: 24 } };
  },
  'sweep:counters#full-page': async () => {
    await run(
      `INSERT INTO counters (bucket, window_start, n, expires_at)
      SELECT 'join:' || value, 1, 1, 5 FROM json_each(?1)`,
      NUMBERS(1_000),
    );
    await sweep('counters');
    return { least: { rw: 1_000 } };
  },
  'sweep:devices#full-page': async () => {
    const account = await makeAccount();
    await run(
      `INSERT INTO devices (id, secret_hash, kind, account_id, session_epoch, created_at, last_seen_at,
        expires_at, push_endpoint, push_p256dh, push_auth)
      SELECT 'd' || value, x'00', 'account', ?1, 1, 1, 1, 5, 'https://web.push.apple.com/' || value, 'k', 'a'
      FROM json_each(?2)`,
      account,
      NUMBERS(200),
    );
    await sweep('devices');
    return { least: { rw: 200 } };
  },
  'sweep:invites#full-page': async () => {
    await run(
      `INSERT INTO invites (id, secret_hash, created_by, created_at, expires_at)
      SELECT 'i' || value, x'00', ?1, 1, 5 FROM json_each(?2)`,
      await makeAccount(),
      NUMBERS(1_000),
    );
    await sweep('invites');
    return { least: { rw: 1_000 } };
  },
  'sweep:retention#full-page': async () => {
    await run(
      `INSERT INTO account_events (account_id, seq, kind, created_at)
      SELECT ?1, value, 'device.signin', 1 FROM json_each(?2)`,
      await makeAccount(),
      NUMBERS(1_100),
    );
    await run(
      "INSERT INTO usage_daily (day, metric, value) SELECT '2020-01-01', 'm' || value, 1 FROM json_each(?1)",
      NUMBERS(500),
    );
    await run(
      `INSERT INTO groups (id, kind, name, created_at, last_activity_at, deleted_at, purge_after)
      SELECT 'g' || value, 'group', 'x', 1, 1, 1, 5 FROM json_each(?1)`,
      NUMBERS(200),
    );
    await sweep('retention');
    return { least: { rw: 1_500 } };
  },
  'sweep:dormant#fifty-groups': async () => {
    const from = QUIET + 366 * DAY;
    for (let i = 0; i < 50; i += 1) await shared();
    await run('UPDATE seats SET account_id = NULL');
    await sweep('dormant', from);
    return { from, least: { rw: 200 } };
  },
  'sweep:refold#long-histories': async () => {
    const parts = await edited();
    await sweep('refold');
    return { parts, least: { rr: 3_000 } };
  },
  // Four alerts and one to the owner, two sweeps and a step of a purge: the most that one run leases.
  'run#full': async () => {
    const parts = await crowded();
    for (const name of ['bo', 'cy', 'di', 'ed']) await signedIn(await reachable(name));
    const owner = await reachable('ana', 'owner');
    await run("INSERT INTO meta (key, value) VALUES ('owner_setup_done', ?1)", owner);
    const payload = { m: 'csp', at: OVER };
    await queue({ id: 'owner_alert:csp:2027-01-13', kind: 'owner_alert', payload });
    await sweep('alerts');
    await sweep('invites');
    return { from: OVER, parts: { ...parts, push: fakeSender() }, least: { pushes: 5 }, jobs: 8 };
  },
};

/** The key of a job's scenario among the budgets. */
const keyOf = (scene: string): string => `job ${scene}`;
/** The definition that a scenario is about; none for one of several jobs. */
const defOf = (scene: string): JobDef | undefined => JOBS.get(scene.split('#')[0] ?? '');

describe('the budget of the jobs', () => {
  it.each(Object.entries(SCENES))('holds for %s', async (scene, make) => {
    const { parts = {}, from = QUIET, least, jobs = 1 } = await make();
    const runs: Ran[] = [];
    const kind = defOf(scene)?.kind ?? 'purge_group';
    // A sweep may queue other jobs, which have rows of their own.
    for (let i = 0; i < 30; i += 1) {
      const line = await runAt(from + i * MINUTE, JOBS, parts);
      if (!line.jobs.includes(kind)) break;
      runs.push(line);
    }
    expect(runs.length).toBeLessThan(30);
    expect(runs[0]?.jobs).toHaveLength(jobs);
    expect(runs.flatMap(({ log }) => log.errors)).toEqual([]);
    const most = (of: (line: Ran) => number): number => Math.max(...runs.map(of));
    for (const [key, n] of Object.entries(least))
      expect(
        most((line) => line[key as 'rw']),
        key,
      ).toBeGreaterThanOrEqual(n as number);
    const cost: Budget = {
      queries: most(({ q }) => q),
      read: Math.ceil(most(({ rr }) => rr) * 1.25),
      written: most(({ rw }) => rw),
    };
    expect(cost, scene).toEqual(BUDGETS[keyOf(scene)]);
    // The calls to other services count as queries do.
    expect(most(({ q, ext }) => q + ext)).toBeLessThanOrEqual(MAX_QUERIES);
    // What the job says of itself decides whether a run may start it, so it must be no less.
    const def = defOf(scene);
    if (def)
      expect(cost.written).toBeLessThanOrEqual(
        def.worst.written + JOB_END.written + RUN_END.written,
      );
  });

  it('has a row for every job, and none for a job that is not there', () => {
    const jobs = Object.keys(BUDGETS).filter((key) => key.startsWith('job '));
    expect(jobs.sort()).toEqual([...Object.keys(SCENES), 'idle#any'].map(keyOf).sort());
    const named = new Set(
      Object.keys(SCENES)
        .filter(defOf)
        .map((scene) => scene.split('#')[0]),
    );
    expect([...named].sort()).toEqual([...JOBS.keys()].sort());
  });
});

describe('a run with nothing to do', () => {
  it('costs what it did, and all of a day write few rows', async () => {
    // Jobs that wait for a later day, as the purges of a well used ledger do, cost it nothing.
    await run(
      `INSERT INTO jobs (id, kind, due_at, group_id, created_at)
      SELECT 'purge_group:' || value, 'purge_group', ?1, value, 1 FROM json_each(?2)`,
      OVER,
      NUMBERS(500),
    );
    const costs = new Map<string, number>();
    const most: Budget = { queries: 0, read: 0, written: 0 };
    let writtenByAll = 0;
    for (let i = 0; i < 1_440; i += 1) {
      const { jobs, q, rr, rw } = await runAt(TEST_EPOCH + i * MINUTE);
      if (jobs.length > 0) continue;
      writtenByAll += rw;
      most.queries = Math.max(most.queries, q);
      most.read = Math.max(most.read, Math.ceil(rr * 1.25));
      most.written = Math.max(most.written, rw);
      const cost = `${q} queries, ${rr} read, ${rw} written`;
      costs.set(cost, (costs.get(cost) ?? 0) + 1);
    }
    expect(Object.fromEntries(costs)).toEqual({
      // The first run of all leaves its note, and the others each 5 minutes or after jobs.
      '3 queries, 24 read, 2 written': 1,
      '3 queries, 25 read, 0 written': 1_056,
      '3 queries, 25 read, 1 written': 263,
      // Five minutes of each hour ask for the jobs that must be there.
      '4 queries, 28 read, 0 written': 92,
      '4 queries, 31 read, 0 written': 3,
    });
    expect(most).toEqual(BUDGETS[keyOf('idle#any')]);
    expect(writtenByAll).toBeLessThanOrEqual(300);
  }, 60_000);
});
