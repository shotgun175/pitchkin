import { env } from 'cloudflare:workers';
import { SWEEP_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { JOBS } from '../../src/jobs/registry';
import { apply } from '../helpers/apply';
import { HOUR, MINUTE, queue, QUIET, runAt, waiting, type Ran } from '../helpers/jobs';
import { DAY, putAway, run, shared } from '../helpers/join';
import { op } from '../helpers/plan';
import { guest, runOut, tablesWith } from '../helpers/purge';
import { emptyLedger, rowsOf } from '../helpers/signin';
import {
  makeAccount,
  makeDevice,
  makeGrant,
  makeGroup,
  makeInvite,
  makeSeat,
} from '../helpers/world';

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.prepare('DELETE FROM usage_daily').run();
});
afterEach(() => overrideDeps(null));

const NEXT_DAY = TEST_EPOCH + DAY + 5 * MINUTE;
const sweep = (name: string): Promise<void> => queue({ id: `sweep:${name}`, kind: 'sweep' });
/** Runs a sweep until it waits for its next period, and gives its runs. */
async function sweepAll(name: string, next: number): Promise<Ran[]> {
  const runs: Ran[] = [];
  for (let i = 0; i < 12; i += 1) {
    runs.push(await runAt(QUIET + i * MINUTE));
    const job = (await waiting())[`sweep:${name}`] as { due_at: number; payload: unknown };
    if (job.due_at === next) {
      expect(job.payload).toBeNull();
      return runs;
    }
  }
  throw new Error(`the sweep of ${name} does not end`);
}
const idsOf = async (table: 'devices' | 'invites' | 'jobs'): Promise<unknown[]> =>
  (await rowsOf(table)).map(({ id }) => id);

describe('the sweep of the counters', () => {
  it('drops those whose window is over, and only those', async () => {
    for (const [bucket, until] of [
      ['over', QUIET],
      ['open', QUIET + 1],
    ] as const)
      await run('INSERT INTO counters VALUES (?1, 1, 1, ?2)', bucket, until);
    await sweep('counters');
    await sweepAll('counters', TEST_EPOCH + HOUR + 5 * MINUTE);
    expect((await rowsOf('counters')).map(({ bucket }) => bucket)).toEqual(['open']);
  });

  it('takes three runs for 2,500 of them, at most 1,000 in each', async () => {
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500)
      INSERT INTO counters SELECT 'join:' || (i / 2), i, 1, 5 FROM n`,
    );
    await sweep('counters');
    const runs = await sweepAll('counters', TEST_EPOCH + HOUR + 5 * MINUTE);
    expect(runs).toHaveLength(3);
    expect(Math.max(...runs.map(({ rw }) => rw))).toBeLessThan(1_050);
    expect(await rowsOf('counters')).toEqual([]);
  });
});

describe('the sweep of the devices', () => {
  it('takes the notices of an expired one, and deletes it 30 days after it ended', async () => {
    const endpoint = 'https://push.example.com/x';
    const month = QUIET - 30 * DAY;
    const phone = async (o: object): Promise<string> => (await makeDevice({ endpoint, ...o })).id;
    const live = await phone({ expiresAt: QUIET + 1 });
    const expired = await phone({ expiresAt: QUIET });
    const [oldest, newest] = [
      await phone({ expiresAt: month - 1 }),
      await phone({ expiresAt: month }),
    ];
    const gone = await phone({ revokedAt: month - 1 });
    const revoked = await phone({ revokedAt: month, endpoint: null });
    // A new password ended the sessions of these without a word on their rows.
    const account = await makeAccount();
    await run('UPDATE accounts SET session_epoch = 2 WHERE id = ?1', account);
    const old = await phone({ account, lastSeenAt: month - 1 });
    const kept = [
      await phone({ account, lastSeenAt: month }),
      await phone({ account, epoch: 2, lastSeenAt: month - 1 }),
      await phone({ account, epoch: 2, lastSeenAt: month - 1, expiresAt: QUIET }),
    ];
    const { g } = await shared();
    const seat = await makeSeat(g);
    await run("UPDATE devices SET old_secret_hash = x'01'");
    await makeGrant(oldest, g, seat);
    await makeGrant(live, g, seat);
    await sweep('devices');
    await sweepAll('devices', NEXT_DAY);
    const left = new Map((await rowsOf('devices')).map((row) => [row['id'], row['push_endpoint']]));
    expect([oldest, gone, old].filter((id) => left.has(id))).toEqual([]);
    expect(kept.filter((id) => left.has(id))).toEqual(kept);
    expect([live, expired, newest, revoked].map((id) => left.get(id))).toEqual([
      endpoint,
      null,
      null,
      null,
    ]);
    const replaced = (await rowsOf('devices')).filter((row) => row['old_secret_hash'] !== null);
    expect(
      replaced.map(({ id }) => id).filter((id) => [expired, newest].includes(String(id))),
    ).toEqual([]);
    expect(replaced.map(({ id }) => id)).toContain(live);
    expect((await rowsOf('guest_grants')).map((row) => row['device_id'])).toEqual([live]);
  });

  it('takes the notices of a page of 200 at a time', async () => {
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250)
      INSERT INTO devices (id, secret_hash, kind, created_at, last_seen_at, expires_at,
        push_endpoint, push_p256dh, push_auth)
      SELECT printf('d%05d', i), x'00', 'guest', 1, 1, ?1, 'https://push.example.com/' || i, 'p', 'a' FROM n`,
      QUIET,
    );
    await sweep('devices');
    await runAt(QUIET);
    const left = (await rowsOf('devices')).filter((row) => row['push_endpoint'] !== null);
    expect(left).toHaveLength(50);
  });

  it('goes through 450 of them in three runs', async () => {
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 450)
      INSERT INTO devices (id, secret_hash, kind, created_at, last_seen_at, expires_at)
      SELECT printf('d%05d', i), x'00', 'guest', 1, 1, 2 FROM n`,
    );
    await sweep('devices');
    expect(await sweepAll('devices', NEXT_DAY)).toHaveLength(3);
    expect(await rowsOf('devices')).toEqual([]);
  });
});

describe('the sweep of the invites', () => {
  it('deletes one 30 days after it was used, expired or revoked', async () => {
    const account = await makeAccount();
    const month = QUIET - 30 * DAY;
    const later = { expiresAt: QUIET + DAY };
    const kept = [
      await makeInvite(account, later),
      await makeInvite(account, { expiresAt: month }),
      await makeInvite(account, { ...later, usedAt: month }),
      await makeInvite(account, { ...later, revokedAt: month }),
    ];
    await makeInvite(account, { expiresAt: month - 1 });
    await makeInvite(account, { ...later, usedAt: month - 1 });
    await makeInvite(account, { ...later, revokedAt: month - 1 });
    await sweep('invites');
    await sweepAll('invites', NEXT_DAY);
    expect((await idsOf('invites')).sort()).toEqual(kept.map(({ id }) => id).sort());
  });
});

describe('the sweep of what is kept for a time', () => {
  const EVENT =
    "INSERT INTO account_events (account_id, seq, kind, created_at) VALUES (?1, ?2, 'device.signin', ?3)";

  it('deletes the history of accounts and the counts of days after 400 days', async () => {
    const accounts = [await makeAccount(), await makeAccount()];
    for (const account of accounts) {
      await run(EVENT, account, 1, QUIET - 400 * DAY - 1);
      await run(EVENT, account, 2, QUIET - 400 * DAY);
    }
    // 2026-10-15 is day 0, and 2025-09-10 is 400 days before it.
    for (const day of ['2025-09-09', '2025-09-10'])
      await run("INSERT INTO usage_daily VALUES (?1, 'requests', 3)", day);
    await sweep('retention');
    await sweepAll('retention', NEXT_DAY);
    expect((await rowsOf('account_events')).map(({ seq }) => seq)).toEqual([2, 2]);
    const days = (await rowsOf('usage_daily')).map(({ day }) => day);
    expect([...new Set(days)].sort()).toEqual(['2025-09-10', '2026-10-15']);
  });

  it('takes a long history in parts, of all accounts', async () => {
    const accounts = [await makeAccount(), await makeAccount()];
    for (const account of accounts)
      await run(
        `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 700)
        INSERT INTO account_events (account_id, seq, kind, created_at) SELECT ?1, i, 'device.signin', 5 FROM n`,
        account,
      );
    await sweep('retention');
    const runs = await sweepAll('retention', NEXT_DAY);
    expect(Math.max(...runs.map(({ rw }) => rw))).toBeLessThan(1_100);
    expect(await rowsOf('account_events')).toEqual([]);
  });

  it('queues the purge of a group that lost it, and of no other', async () => {
    const past = TEST_EPOCH - 91 * DAY;
    const [lost, stuck, waits, young] = [
      await shared(),
      await shared(),
      await shared(),
      await shared(),
    ];
    for (const { g } of [lost, stuck, waits]) await putAway(g, 'dormant', past);
    await putAway(young.g);
    await makeGroup();
    await run('UPDATE groups SET purging_at = 5 WHERE id = ?1', stuck.g);
    await run('UPDATE jobs SET due_at = ?1', QUIET + DAY);
    for (const { g } of [lost, stuck, young])
      await run('DELETE FROM jobs WHERE id = ?1', `purge_group:${g}`);
    await sweep('retention');
    let ran: Ran | null = null;
    for (let i = 0; i < 3 && !(await idsOf('jobs')).includes(`purge_group:${lost.g}`); i += 1)
      ran = await runAt(QUIET + i * MINUTE);
    expect(ran?.outcomes).toEqual(['again']);
    const jobs = (await rowsOf('jobs')).filter(({ kind }) => kind === 'purge_group');
    expect(new Map(jobs.map((job) => [job['group_id'], job['id']]))).toEqual(
      new Map([lost, stuck, waits].map(({ g }) => [g, `purge_group:${g}`])),
    );
    expect(jobs.filter((job) => (job['due_at'] as number) <= QUIET + 3 * MINUTE)).toHaveLength(2);
    await runOut(QUIET + 5 * MINUTE);
    for (const { g } of [lost, stuck]) expect(await tablesWith(g)).toEqual([]);
    for (const { g } of [waits, young]) expect(await tablesWith(g)).toContain('ops');
  });

  it('looks at every account and every group, 200 at a time', async () => {
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 401)
      INSERT INTO accounts (id, display_name, created_at, updated_at) SELECT printf('a%05d', i), 'Bo', 1, 1 FROM n`,
    );
    await run(EVENT, 'a00401', 1, 5);
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 401)
      INSERT INTO groups (id, kind, name, created_at, last_activity_at)
      SELECT printf('g%05d', i), 'group', 'Trip', 1, 1 FROM n`,
    );
    await run("UPDATE groups SET deleted_at = 1, purge_after = 5 WHERE id = 'g00401'");
    await sweep('retention');
    for (let i = 0; i < 6; i += 1) await runAt(QUIET + i * MINUTE);
    expect(await rowsOf('account_events')).toEqual([]);
    expect((await idsOf('jobs')).sort()).toEqual(['purge_group:g00401', 'sweep:retention']);
    expect((await waiting())['sweep:retention']).toMatchObject({ due_at: NEXT_DAY, payload: null });
  });

  it('leaves a group that a member restored and whose guests use it', async () => {
    const { g, ana } = await shared();
    await guest(g);
    await apply(ana, [op('group.delete', { g, b: 1 })], { now: TEST_EPOCH - 100 * DAY });
    await apply(ana, [op('group.restore', { g, b: 2 })], { now: TEST_EPOCH - 99 * DAY });
    await sweep('retention');
    await sweepAll('retention', NEXT_DAY);
    expect(await idsOf('jobs')).toEqual(['sweep:retention']);
  });
});

describe('the jobs and their statements', () => {
  it('has one for every sweep that the clock queues, and pauses only what can wait', () => {
    const sweeps = ['counters', 'devices', 'invites', 'retention', 'alerts', 'dormant', 'refold'];
    for (const name of sweeps) expect(JOBS.has(`sweep:${name}`), name).toBe(true);
    const pausable = [...JOBS].filter(([, def]) => def.pausable).map(([id]) => id);
    expect(pausable.sort()).toEqual(['purge_group', 'sweep:dormant']);
  });

  it('pages whole tables in jobs only, which no request imports', () => {
    const files = import.meta.glob('../../src/**/*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const having = (text: RegExp): string[] =>
      Object.keys(files)
        .filter((file) => text.test(files[file] ?? ''))
        .map((file) => file.replace('../../src/', ''))
        .sort();
    const pagers = ['purge-group', 'sweep-dormant', 'sweep-refold', 'sweep-simple'];
    expect(having(/SWEEP_STATEMENTS/)).toEqual(pagers.map((name) => `jobs/${name}.ts`));
    for (const name of pagers)
      expect(having(new RegExp(`/${name}'`)), name).toEqual(['jobs/registry.ts']);
    expect(having(/\/registry'/)).toEqual(['jobs/dispatcher.ts']);
    expect(Object.keys(SWEEP_STATEMENTS).length).toBeGreaterThan(0);
  });
});
