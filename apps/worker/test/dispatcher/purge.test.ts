import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { JOBS } from '../../src/jobs/registry';
import type { Db } from '../../src/ports/db';
import { apply, stored, type Who } from '../helpers/apply';
import { ledger } from '../helpers/db';
import { MINUTE, queue, QUIET, runAt, waiting } from '../helpers/jobs';
import { askJoin, BO, CY, DAY, DI, newId, putAway, run, shared } from '../helpers/join';
import { creates, op } from '../helpers/plan';
import {
  addFile,
  fakeBlobs,
  grow,
  guest,
  mentions,
  OVER,
  rowsOfGroup,
  runOut,
  small,
  tablesWith,
  twinOf,
} from '../helpers/purge';
import {
  beforeBatch,
  beforeRead,
  deviceRow,
  emptyLedger,
  eventsOf,
  rowsOf,
  withDb,
} from '../helpers/signin';
import { given, post } from '../helpers/sync';
import { makeGroup, makeSeat } from '../helpers/world';

beforeEach(async () => {
  await emptyLedger();
  await run('DELETE FROM usage_daily');
});
afterEach(() => overrideDeps(null));

const DELETED = TEST_EPOCH;
/** Has a member delete a group, or bring it back, at a time. */
const move = (who: Who, k: 'group.delete' | 'group.restore', g: string, b: number, now = DELETED) =>
  apply(who, [op(k, { g, b })], { now });
const purgeOf = (g: string): string => `purge_group:${g}`;
/** What a group is made of. */
const sizeOf = async (g: string): Promise<number[]> => {
  const { seats, entities, ops } = await stored(g);
  return [seats.length, entities.length, ops.length];
};
const groupOf = async (g: string) => (await stored(g)).group;

describe('the purge of a deleted group', () => {
  it('erases all of a large group in six runs, and nothing of any other', async () => {
    const store = fakeBlobs(0, 1);
    const { g, ana } = await shared();
    const other = await small(store);
    await grow(g, 1_199, 700);
    for (const seat of [BO, CY, DI]) await guest(g, seat);
    await mentions(g, ana.account ?? '');
    await addFile(g);
    for (const slot of [0, 1]) store.hold(slot, g, await addFile(g, slot), 3);
    await move(ana, 'group.delete', g, 1);
    const before = await stored(other.g);
    const [files, mentioned] = [store.left(), await tablesWith(other.g)];
    expect(await sizeOf(g)).toEqual([4, 700, 1_200]);

    const runs = await runOut(OVER, { blobs: store.blobs });
    expect(runs.map(({ outcomes }) => outcomes)).toEqual([
      ...Array.from({ length: 5 }, () => ['again']),
      ['done'],
    ]);
    expect(await tablesWith(g)).toEqual([]);
    expect(Math.max(...runs.map(({ rw }) => rw))).toBeLessThanOrEqual(2_000);
    expect(Math.max(...runs.map(({ q, ext }) => q + ext))).toBeLessThanOrEqual(45);
    // 1,200 ops, 700 entities, 4 names, 3 grants, 3 files with 6 parts, a contact, an invite, 5 counters,
    // a job and the group itself.
    const erased = (await rowsOf('usage_daily')).find(({ metric }) => metric === 'purge_rows');
    expect(erased?.['value']).toBe(1_200 + 700 + 4 + 3 + 9 + 1 + 1 + 5 + 1 + 1);

    expect(await stored(other.g)).toEqual(before);
    expect(await tablesWith(other.g)).toEqual(mentioned);
    expect(store.left()).toEqual(files.filter((id) => store.left().includes(id)));
    expect(store.left()).toHaveLength(1);
    expect(store.removed.flat()).toHaveLength(2);
  });

  it('takes no row of a group with the same names, phones, ops, bills and files', async () => {
    const store = fakeBlobs(0);
    const { g, ana } = await small(store);
    // A phone that is a guest in both, with an address for notices, and a file whose id is next to one here.
    await guest(g, CY, 'https://push.example.com/both');
    const twin = await twinOf(g, ana.account ?? '');
    const [file = ''] = store.left();
    const next = file.slice(0, -1) + (file.endsWith('0') ? '1' : '0');
    await run(
      "INSERT INTO files (owner_id, id, status, slot, parts) VALUES (?1, ?2, 'ready', 0, 2)",
      twin,
      next,
    );
    // The twin's copy of the file has the same id, and parts of its own.
    for (const id of [file, next]) store.hold(0, twin, id, 2);
    await move(ana, 'group.delete', g, 1);

    const before = await rowsOfGroup(twin);
    for (const table of [
      'seats',
      'entities',
      'ops',
      'guest_grants',
      'devices',
      'files',
      'counters',
    ])
      expect(before[table], table).not.toEqual([]);
    for (const table of ['contact_seats', 'invites', 'jobs', 'groups'])
      expect(before[table], table).toHaveLength(1);
    // Another purge that is under way, and so has the same mark.
    const marked = await makeGroup({ deletedAt: 1, purgingAt: 1 });
    const outcomes: string[] = [];
    for (let i = 0; i < 9 && outcomes.at(-1) !== 'done'; i += 1) {
      const line = await runAt(OVER + i * MINUTE, JOBS, { blobs: store.blobs });
      outcomes.push(...line.outcomes);
      expect(await rowsOfGroup(twin), String(i)).toEqual(before);
      expect(store.left()).toEqual(expect.arrayContaining([file, next].sort()));
      expect(await tablesWith(marked)).toEqual(['groups']);
    }
    expect(outcomes.at(-1)).toBe('done');
    expect(store.left()).toEqual([file, next].sort());
    expect(await tablesWith(g)).toEqual([]);
  });

  it('finishes one group before the next one that is due', async () => {
    const groups = [await small(), await small()];
    for (const [i, { g, ana }] of groups.entries())
      await move(ana, 'group.delete', g, 1, DELETED + i);
    const left: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      expect((await runAt(OVER + i * MINUTE)).jobs).toEqual(['purge_group']);
      left.push(...(await Promise.all(groups.map(async ({ g }) => (await tablesWith(g)).length))));
    }
    // After three steps nothing is left of the first, and all of the second.
    expect(left.slice(4, 6)).toEqual([0, 10]);
    expect(left.slice(-2)).toEqual([0, 0]);
  });

  it('reads no job and no counter of others', async () => {
    const reads: number[] = [];
    for (const n of [0, 1_000]) {
      const { g, ana } = await small();
      await run(
        `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
        INSERT INTO counters SELECT printf('bootstrap:%05d:x', i), 5, 1, 9e15 FROM n WHERE ?1 > 0`,
        n,
      );
      await run(
        `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
        INSERT INTO jobs (id, kind, due_at, group_id, created_at)
        SELECT printf('later:%05d', i), 'later', 9e15, printf('%05d', i), 1 FROM n WHERE ?1 > 0`,
        n,
      );
      await move(ana, 'group.delete', g, 1);
      const runs = await runOut(OVER);
      expect(await tablesWith(g)).toEqual([]);
      reads.push(runs.reduce((sum, { rr }) => sum + rr, 0));
    }
    expect(Math.abs((reads[1] ?? 0) - (reads[0] ?? 0))).toBeLessThan(20);
  });

  it('tells every account that has a name there once, and nobody else', async () => {
    const { g, ana } = await small();
    const other = await shared();
    const account = other.ana.account ?? '';
    await makeSeat(g, { account });
    await makeSeat(g, { account });
    const gone = await shared();
    await makeSeat(g, { account: gone.ana.account ?? '', status: 'removed' });
    await move(ana, 'group.delete', g, 1);
    await runOut(OVER);
    const told = ['group.purged', null, { g }];
    expect(await eventsOf(ana.account ?? '')).toEqual([told]);
    expect(await eventsOf(account)).toEqual([told]);
    expect(await eventsOf(gone.ana.account ?? '')).toEqual([]);
  });

  it('takes the notices of a phone that has no other group, at its first step', async () => {
    const { g, ana } = await shared();
    const other = await shared();
    const only = await guest(g, BO, 'https://push.example.com/only');
    const both = await guest(g, CY, 'https://push.example.com/both');
    await run(
      'INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, created_at) VALUES (?1, ?2, ?3, 1, 1)',
      both.device,
      other.g,
      BO,
    );
    await move(ana, 'group.delete', g, 1);
    await runAt(OVER);
    expect((await deviceRow(only.device))['push_endpoint']).toBeNull();
    // It asked again while the group was being erased.
    await run(
      "UPDATE devices SET push_endpoint = 'https://push.example.com/late' WHERE id = ?1",
      only.device,
    );
    await runOut(OVER + MINUTE);
    expect((await deviceRow(only.device))['push_endpoint']).toBeNull();
    expect((await deviceRow(both.device))['push_endpoint']).toBe('https://push.example.com/both');
  });

  it('finds the last mention behind a page of others', async () => {
    const { g, ana } = await small();
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
      INSERT INTO invites (id, secret_hash, created_by, created_at, expires_at)
      SELECT printf('!%05d', i), x'00', ?1, 1, 2 FROM n`,
      ana.account ?? '',
    );
    await move(ana, 'group.delete', g, 1);
    await runOut(OVER);
    expect(await tablesWith(g)).toEqual([]);
    const { results } = await run('SELECT count(*) AS n FROM invites');
    expect(results).toEqual([{ n: 1_000 }]);
  });
});

describe('a group with the id of an account', () => {
  it('cannot be made, so its purge takes nothing of the account', async () => {
    const { ana } = await shared();
    const account = ana.account ?? '';
    await addFile(account);
    const made = await apply(ana, [{ ...creates(account), id: newId() }]);
    expect(made.results).toMatchObject([{ status: 422, code: 'rejected', reason: 'id_taken' }]);
    expect(await groupOf(account)).toBeNull();
    expect(await rowsOf('files')).toHaveLength(1);
  });

  it('cannot be made either when the account is made at the same moment', async () => {
    const { ana } = await shared();
    const id = newId();
    const db = beforeBatch(HOT_STATEMENTS.guardNewGroups, () =>
      run(
        "INSERT INTO accounts (id, display_name, locale, created_at, updated_at) VALUES (?1, 'Bo', 'en', 1, 1)",
        id,
      ),
    );
    const made = await apply(ana, [{ ...creates(id), id: newId() }], { db });
    expect(made.results).toMatchObject([{ status: 422, code: 'rejected', reason: 'id_taken' }]);
    expect(await groupOf(id)).toBeNull();
  });
});

describe('a purge that must not start', () => {
  it('needs the head that was read, a deletion, the end of the 90 days and no mark', async () => {
    const guard = (g: string, head: number, now: number): Promise<unknown> =>
      ledger().batch([{ sql: HOT_STATEMENTS.guardPurgeStart, params: [g, head, now] }]);
    const { g } = await shared();
    await run('UPDATE groups SET head_seq = 9, deleted_at = 1, purge_after = 5 WHERE id = ?1', g);
    await expect(guard(g, 9, 5)).resolves.toBeDefined();
    await expect(guard(g, 8, 5)).rejects.toMatchObject({ kind: 'guard' });
    await expect(guard(g, 9, 4)).rejects.toMatchObject({ kind: 'guard' });
    await run('UPDATE groups SET purging_at = 6 WHERE id = ?1', g);
    await expect(guard(g, 9, 5)).rejects.toMatchObject({ kind: 'guard' });
    await run('UPDATE groups SET purging_at = NULL, deleted_at = NULL WHERE id = ?1', g);
    await expect(guard(g, 9, 5)).rejects.toMatchObject({ kind: 'guard' });
  });

  it('loses against a restore also with a job that the restore does not know', async () => {
    const { g, ana } = await small();
    await move(ana, 'group.delete', g, 1);
    await run("UPDATE jobs SET id = 'twin' WHERE id = ?1", purgeOf(g));
    const db = beforeBatch(HOT_STATEMENTS.guardPurgeStart, () =>
      move(ana, 'group.restore', g, 2, OVER),
    );
    expect((await runAt(OVER, JOBS, withDb(db))).outcomes).toEqual(['stale']);
    expect(await groupOf(g)).toMatchObject({ deleted_at: null, purging_at: null });
    expect(await eventsOf(ana.account ?? '')).toEqual([]);
    expect((await runAt(OVER + 3 * MINUTE)).outcomes).toEqual(['done']);
    expect((await sizeOf(g))[0]).toBe(4);
  });

  it('ends when the group is not deleted or not there', async () => {
    const { g } = await small();
    await queue({ id: purgeOf(g), kind: 'purge_group', group_id: g, due_at: 5 });
    await queue({ id: 'purge_group:none', kind: 'purge_group', group_id: 'none', due_at: 6 });
    const [size, runs] = [await sizeOf(g), await runOut(QUIET)];
    expect(runs.map(({ outcomes }) => outcomes)).toEqual([['done'], ['done']]);
    expect(await sizeOf(g)).toEqual(size);
    expect((await groupOf(g))?.['purging_at']).toBeNull();
  });

  it('waits for the end of the 90 days', async () => {
    const { g, ana } = await small();
    await move(ana, 'group.delete', g, 1);
    await run("UPDATE jobs SET due_at = 5, payload = '{}' WHERE id = ?1", purgeOf(g));
    expect((await runAt(OVER - DAY)).outcomes).toEqual(['again']);
    const due = { due_at: DELETED + 90 * DAY, payload: null };
    expect((await waiting())[purgeOf(g)]).toMatchObject(due);
    expect((await groupOf(g))?.['purging_at']).toBeNull();
  });

  it('loses against a restore before its first step, also right before it writes', async () => {
    const parts = [
      null,
      beforeRead(HOT_STATEMENTS.groupHead, () => bring()),
      beforeBatch(HOT_STATEMENTS.guardPurgeStart, () => bring()),
    ];
    let bring: () => Promise<unknown> = () => Promise.resolve();
    for (const [i, db] of parts.entries()) {
      const { g, ana } = await small();
      const size = await sizeOf(g);
      await move(ana, 'group.delete', g, 1);
      bring = () => move(ana, 'group.restore', g, 2, OVER);
      if (db === null) await bring();
      const line = await runAt(OVER, JOBS, db === null ? {} : withDb(db));
      expect(line.outcomes, String(i)).toEqual(db === null ? [] : ['stale']);
      expect(await groupOf(g)).toMatchObject({ deleted_at: null, purging_at: null });
      expect(await sizeOf(g)).toEqual([size[0], size[1], (size[2] ?? 0) + 2]);
      expect(Object.keys(await waiting())).not.toContain(purgeOf(g));
      expect(await eventsOf(ana.account ?? '')).toEqual([]);
    }
  });

  it.each([
    ['it', true],
    ['another group', false],
  ])('forgets the place of the look at the balances when that is at %s', async (_, own) => {
    const { g, ana } = await small();
    const at = own ? g : newId();
    await run(
      "INSERT INTO meta (key, value) VALUES ('refold_cursor', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1",
      at,
    );
    await move(ana, 'group.delete', g, 1);
    await runOut(OVER);
    const left = (await rowsOf('meta')).filter(({ key }) => key === 'refold_cursor');
    expect(left.map(({ value }) => value)).toEqual(own ? [] : [at]);
    await run("DELETE FROM meta WHERE key = 'refold_cursor'");
  });

  it('has a job after a restore and a deletion in one request', async () => {
    const { g, ana } = await small();
    await move(ana, 'group.delete', g, 1);
    const both = [op('group.restore', { g, b: 2 }), op('group.delete', { g, b: 3 })];
    const { results } = await apply(ana, both, { now: DELETED + DAY });
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect((await waiting())[purgeOf(g)]).toMatchObject({ due_at: DELETED + 91 * DAY });
    await runOut(OVER + DAY);
    expect(await tablesWith(g)).toEqual([]);
  });

  it('leaves the new time of a group that was restored and deleted again meanwhile', async () => {
    const { g, ana } = await small();
    await move(ana, 'group.delete', g, 1);
    const db = beforeRead(HOT_STATEMENTS.groupHead, async () => {
      await move(ana, 'group.restore', g, 2, OVER);
      await move(ana, 'group.delete', g, 3, OVER);
    });
    expect((await runAt(OVER, JOBS, withDb(db))).outcomes).toEqual(['stale']);
    expect((await waiting())[purgeOf(g)]).toMatchObject({ due_at: OVER + 90 * DAY });
    expect((await runAt(OVER + 5 * MINUTE)).outcomes).toEqual([]);
    expect((await groupOf(g))?.['purging_at']).toBeNull();
  });
});

describe('a purge that something comes between', () => {
  /** The steps of the purge of a small group. */
  const STEPS = 4;

  /** Tries to bring a group back, by a member and by its link. */
  const restore = async (g: string, ana: Who, now: number): Promise<number[]> => {
    given({}, now);
    await run('UPDATE devices SET expires_at = ?1', now + DAY);
    const { group } = await stored(g);
    const answer = await post(ana, {
      ops: [op('group.restore', { g, b: Number(group?.['rev'] ?? 2) })],
    });
    const { results } = (await answer.json()) as { results: { status: number }[] };
    const link = await askJoin(g, { seat: DI, restore: true });
    return [results[0]?.status ?? 0, link.status];
  };

  it('ends in a whole group before its first step, and in none after each later one', async () => {
    for (let point = 0; point <= STEPS; point += 1) {
      await emptyLedger();
      const store = fakeBlobs(0);
      const { g, ana } = await small(store);
      await putAway(g, 'dormant', DELETED);
      const size = await sizeOf(g);
      const last = OVER - DAY;
      for (let i = 0; i < point; i += 1)
        expect((await runAt(OVER + i * MINUTE, JOBS, { blobs: store.blobs })).jobs).toHaveLength(1);
      const answers = await restore(g, ana, point === 0 ? last : OVER + point * MINUTE);
      await runOut(OVER + 10 * MINUTE, { blobs: store.blobs });
      if (point === 0) {
        expect(answers[0]).toBe(200);
        expect(await groupOf(g)).toMatchObject({ deleted_at: null, purging_at: null });
        const [seats, entities, ops] = await sizeOf(g);
        expect([seats, entities]).toEqual([size[0], size[1]]);
        expect(ops).toBeGreaterThan(size[2] ?? 0);
        expect(store.left()).toHaveLength(1);
      } else {
        expect(answers, String(point)).toEqual([404, 404]);
        expect(await tablesWith(g)).toEqual([]);
        expect(store.left()).toEqual([]);
      }
    }
  });

  it('goes on after a run that died at any of its steps', async () => {
    for (let point = 0; point < STEPS; point += 1) {
      const store = fakeBlobs(0);
      const { g, ana } = await small(store);
      await move(ana, 'group.delete', g, 1);
      for (let i = 0; i < point; i += 1)
        await runAt(OVER + i * MINUTE, JOBS, { blobs: store.blobs });
      const before = await sizeOf(g);
      // Nothing can be stored any more once the job has done its work.
      const dead: Db = {
        ...ledger(),
        batch: (stmts) =>
          stmts.some(({ sql }) => sql === HOT_STATEMENTS.guardLease)
            ? Promise.reject(new Error('gone'))
            : ledger().batch(stmts),
      };
      const line = await runAt(OVER + point * MINUTE, JOBS, {
        ...withDb(dead),
        blobs: store.blobs,
      });
      expect(line.outcomes).toEqual(['stuck']);
      expect(await sizeOf(g)).toEqual(before);
      await runOut(OVER + 10 * MINUTE, { blobs: store.blobs });
      expect(await tablesWith(g)).toEqual([]);
      expect(store.left()).toEqual([]);
      expect(await eventsOf(ana.account ?? '')).toHaveLength(1);
    }
  });

  it('comes to the same end with a second job for the group, whichever takes a step', async () => {
    const store = fakeBlobs(0);
    const { g, ana } = await small(store);
    await move(ana, 'group.delete', g, 1);
    const twin = { kind: 'purge_group', group_id: g, due_at: OVER - 2 * MINUTE };
    await queue({ id: `${purgeOf(g)}:again`, ...twin });
    const runs = await runOut(OVER, { blobs: store.blobs });
    expect(runs.length).toBeGreaterThan(1);
    expect(await tablesWith(g)).toEqual([]);
    expect(await waiting()).toEqual({});
    expect(await eventsOf(ana.account ?? '')).toHaveLength(1);
  });

  it('takes nothing when another job finished the group meanwhile', async () => {
    const { g, ana } = await small();
    await move(ana, 'group.delete', g, 1);
    await runAt(OVER);
    await runAt(OVER + MINUTE);
    const db = beforeBatch(HOT_STATEMENTS.guardPurging, async () => {
      await queue({ id: 'twin', kind: 'purge_group', group_id: g, due_at: 5 });
      await runOut(OVER + 12 * MINUTE);
    });
    expect((await runAt(OVER + 2 * MINUTE, JOBS, withDb(db))).outcomes).toEqual(['stale']);
    expect(await tablesWith(g)).toEqual([]);
    expect(await eventsOf(ana.account ?? '')).toHaveLength(1);
  });
});

describe('a purge at its later steps', () => {
  it('erases nothing more of a group that is no longer marked, whoever took the mark away', async () => {
    const { g, ana } = await small();
    await move(ana, 'group.delete', g, 1);
    await runAt(OVER);
    const size = await sizeOf(g);
    const db = beforeBatch(HOT_STATEMENTS.guardPurging, () =>
      run('UPDATE groups SET purging_at = NULL, deleted_at = NULL WHERE id = ?1', g),
    );
    expect((await runAt(OVER + MINUTE, JOBS, withDb(db))).outcomes).toEqual(['stale']);
    expect((await runAt(OVER + 4 * MINUTE)).outcomes).toEqual(['done']);
    expect(await sizeOf(g)).toEqual(size);
  });

  it('takes the parts of 20 files in at most four databases at a time', async () => {
    const store = fakeBlobs(0, 1, 2, 3, 4);
    const { g, ana } = await small();
    for (let i = 0; i < 26; i += 1) store.hold(i % 5, g, await addFile(g, i % 5), 1);
    await move(ana, 'group.delete', g, 1);
    await runAt(OVER);
    const left: number[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const { ext } = await runAt(OVER + i * MINUTE, JOBS, { blobs: store.blobs });
      expect(ext).toBeLessThanOrEqual(4);
      left.push(store.left().length);
    }
    expect(left[0]).toBeGreaterThanOrEqual(6);
    expect(left[0]).toBeLessThan(26);
    expect(left[2]).toBe(0);
    await runOut(OVER + 4 * MINUTE);
    expect(await tablesWith(g)).toEqual([]);
  });

  it('runs beside a sweep of the same minute', async () => {
    const { g, ana } = await small();
    await move(ana, 'group.delete', g, 1);
    await queue({ id: 'sweep:retention', kind: 'sweep' });
    expect((await runAt(OVER)).outcomes).toEqual(['again', 'again']);
  });

  it('goes on in a long table where it stopped, and keeps its own job until the end', async () => {
    const { g, ana } = await small();
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5500)
      INSERT INTO invites (id, secret_hash, created_by, group_id, created_at, expires_at)
      SELECT printf('z%05d', i), x'00', ?1, CASE WHEN i % 5000 = 0 THEN ?2 END, 1, 2 FROM n`,
      ana.account ?? '',
      g,
    );
    await move(ana, 'group.delete', g, 1);
    const runs = await runOut(OVER);
    // The mark, the rows of the group, and two looks for what names it.
    expect(runs.map(({ outcomes }) => outcomes[0])).toEqual(['again', 'again', 'again', 'done']);
    expect(await tablesWith(g)).toEqual([]);
    expect(await rowsOf('invites')).toHaveLength(5_499);
  });
});

describe('a purge that fails', () => {
  it('keeps all there is while it cannot reach the parts, and tries again each day', async () => {
    const store = fakeBlobs(1);
    const { g, ana } = await small();
    const file = await addFile(g, 0);
    await move(ana, 'group.delete', g, 1);
    await runAt(OVER);
    const size = await sizeOf(g);
    let now = OVER;
    const outcomes: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      now = Number(((await waiting())[purgeOf(g)] as { due_at: number }).due_at) + 11 * MINUTE;
      outcomes.push(...(await runAt(now, JOBS, { blobs: store.blobs })).outcomes);
    }
    expect(outcomes).toEqual(['retry', 'retry', 'retry', 'retry', 'final']);
    const jobs = await waiting();
    expect(jobs[purgeOf(g)]).toEqual({
      due_at: now + DAY,
      attempts: 0,
      last_error: null,
      payload: null,
    });
    expect(Object.keys(jobs).filter((id) => id.startsWith('owner_alert:'))).toHaveLength(1);
    expect(await sizeOf(g)).toEqual(size);
    expect(await tablesWith(g)).toContain('files');

    const found = fakeBlobs(0);
    found.hold(0, g, file, 2);
    await run("DELETE FROM jobs WHERE kind = 'owner_alert'");
    await runOut(now + DAY, { blobs: found.blobs });
    expect(await tablesWith(g)).toEqual([]);
    expect(found.left()).toEqual([]);
  });
});
