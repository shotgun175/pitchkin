import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { parseOpRecord } from '@pitchkin/engine';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { JOBS } from '../../src/jobs/registry';
import { stored } from '../helpers/apply';
import { MINUTE, queue, QUIET, runAt, waiting } from '../helpers/jobs';
import { BO, CY, DAY, join, peek, run, shared } from '../helpers/join';
import { guest, OVER } from '../helpers/purge';
import { beforeBatch, emptyLedger, rowsOf, withDb } from '../helpers/signin';
import { given } from '../helpers/sync';
import { makeAccount } from '../helpers/world';

beforeEach(async () => {
  await emptyLedger();
  await env.LEDGER.prepare("DELETE FROM meta WHERE key = 'dormant_paused'").run();
});
afterEach(() => overrideDeps(null));

/** A year and a day after the groups of these tests were last used: a Saturday. */
const LATER = QUIET + 366 * DAY;
const YEAR_AGO = LATER - 365 * DAY;
/** 00:05 UTC of the Sunday after. */
const SUNDAY = LATER - 26 * MINUTE + DAY;

/** A group that nobody with an account has a name in, last used at the start of the tests. */
async function idle(): Promise<string> {
  const { g } = await shared();
  await run('UPDATE seats SET account_id = NULL WHERE group_id = ?1', g);
  return g;
}
const sweep = (now = LATER, parts = {}) => runAt(now, JOBS, parts);
const queued = (): Promise<void> => queue({ id: 'sweep:dormant', kind: 'sweep' });
const awayAt = async (g: string): Promise<unknown> => (await stored(g)).group?.['deleted_at'];
const putAwayNow = async (): Promise<number> =>
  (await rowsOf('groups')).filter(({ deleted_at }) => deleted_at !== null).length;

describe('the sweep that puts groups away', () => {
  it('deletes one that nobody used for a year, as the server, for 90 days', async () => {
    const g = await idle();
    const before = await stored(g);
    await queued();
    expect((await sweep()).outcomes).toEqual(['again']);
    const after = await stored(g);
    const last = after.ops.at(-1);
    expect(after.ops.slice(0, -1)).toEqual(before.ops);
    expect(last).toMatchObject({
      kind: 'group.delete',
      entity_kind: 'group',
      entity_id: g,
      seq: before.ops.length + 1,
      rev: Number(before.group?.['rev']) + 1,
      prev_seq: before.group?.['last_seq'],
      actor_kind: 'system',
      actor_seat_id: null,
      device_id: null,
      delta: null,
      client_at: null,
      created_at: LATER,
      state: { ...before.ops[0]?.state, del: 1, why: 'dormant' },
    });
    expect(parseOpRecord(last)).toEqual({ ok: true, value: last });
    expect(after.group).toEqual({
      ...before.group,
      head_seq: before.ops.length + 1,
      last_seq: before.ops.length + 1,
      rev: Number(before.group?.['rev']) + 1,
      deleted_at: LATER,
      purge_after: LATER + 90 * DAY,
      quota_day: '2027-10-16',
      quota_base_seq: before.ops.length,
      quota_bytes: JSON.stringify(last?.state).length,
    });
    expect([after.seats, after.entities]).toEqual([before.seats, before.entities]);
    expect(await waiting()).toMatchObject({
      [`purge_group:${g}`]: { due_at: LATER + 90 * DAY },
      'sweep:dormant': { due_at: SUNDAY, payload: null },
    });
  });

  it('says so when the link is off, since then nobody can bring it back', async () => {
    const g = await idle();
    await run('UPDATE groups SET link_secret = NULL WHERE id = ?1', g);
    await queued();
    await sweep();
    expect((await stored(g)).ops.at(-1)?.state).toMatchObject({ del: 1, why: 'dormant_nolink' });
  });

  it('leaves a group that any one thing keeps alive', async () => {
    const account = await makeAccount();
    const seen = async (g: string, at: number, seat = BO): Promise<string> => {
      const { device } = await guest(g, seat);
      await run('UPDATE devices SET last_seen_at = ?2 WHERE id = ?1', device, at);
      return device;
    };
    const claim = 'UPDATE seats SET account_id = ?2 WHERE group_id = ?1 AND id = ?3';
    const keeps: Record<string, (g: string) => Promise<unknown>> = {
      'an account has a name': (g) => run(claim, g, account, CY),
      'it was used within the year': (g) =>
        run('UPDATE groups SET last_activity_at = ?2 WHERE id = ?1', g, YEAR_AGO),
      'a guest was there within the year': (g) => seen(g, YEAR_AGO),
      'it is personal': (g) => run("UPDATE groups SET kind = 'personal' WHERE id = ?1", g),
      'it is being changed as a whole': (g) =>
        run("UPDATE groups SET bulk_job = 'bulk:x' WHERE id = ?1", g),
      'it is deleted': (g) =>
        run('UPDATE groups SET deleted_at = 5, purge_after = ?2 WHERE id = ?1', g, LATER + DAY),
    };
    const goes: Record<string, (g: string) => Promise<unknown>> = {
      'it was used before the year': (g) =>
        run('UPDATE groups SET last_activity_at = ?2 WHERE id = ?1', g, YEAR_AGO - 1),
      'a guest was there before the year': (g) => seen(g, YEAR_AGO - 1),
      'an account had a name that was removed': async (g) => {
        await run(claim, g, account, CY);
        await run("UPDATE seats SET status = 'removed' WHERE group_id = ?1 AND id = ?2", g, CY);
      },
      'the place of the guest ended': async (g) => {
        await seen(g, LATER);
        await run('UPDATE guest_grants SET revoked_at = 5 WHERE group_id = ?1', g);
      },
      'the link was reset since': async (g) => {
        await seen(g, LATER);
        await run('UPDATE groups SET link_epoch = 2 WHERE id = ?1', g);
      },
      'it is with a friend': (g) => run("UPDATE groups SET kind = 'friend' WHERE id = ?1", g),
    };
    const made = new Map<string, string>();
    for (const [why, make] of [...Object.entries(keeps), ...Object.entries(goes)]) {
      const g = await idle();
      await make(g);
      made.set(why, g);
    }
    await queued();
    await sweep();
    const heads = new Map<unknown, unknown>(
      (await rowsOf('groups')).map((row) => [row['id'], row['deleted_at']]),
    );
    const away = [...made].filter(([, g]) => heads.get(g) === LATER).map(([why]) => why);
    expect(away).toEqual(Object.keys(goes));
  });

  it('puts away at most 50 in a run, and goes on where it stopped', async () => {
    await run('DELETE FROM jobs');
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 260)
      INSERT INTO groups (id, kind, name, head_seq, last_seq, link_secret, created_at, last_activity_at)
      SELECT printf('g%05d', i), 'group', 'Trip', 1, 1, 'x', 5, CASE WHEN i % 4 = 0 THEN 5 ELSE ?1 END FROM n`,
      LATER,
    );
    await run(
      `INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, actor_kind, state, created_at)
      SELECT id, 1, 'op-' || id, 'group.create', 'group', id, 1, 'account',
        '{"name":"Trip","t":"trip","cur":"USD","simp":0}', 5 FROM groups`,
    );
    await queued();
    const counts: number[] = [];
    let cost = 0;
    for (let i = 0; i < 3; i += 1) {
      const { rw, q } = await sweep(LATER + i * MINUTE);
      cost = Math.max(cost, rw);
      expect(q).toBeLessThanOrEqual(45);
      counts.push(await putAwayNow());
    }
    // 65 of 260 are idle: 50 on the first page of 200 groups and 15 behind it.
    expect(counts).toEqual([50, 65, 65]);
    expect(cost).toBeLessThan(500);
    expect((await waiting())['sweep:dormant']).toMatchObject({ due_at: SUNDAY });
  });

  it('puts away 60 on one page in two runs', async () => {
    for (let i = 0; i < 60; i += 1) await idle();
    await queued();
    await sweep();
    expect(await putAwayNow()).toBe(50);
    expect((await waiting())['sweep:dormant']).toMatchObject({ due_at: LATER + MINUTE });
    await sweep(LATER + MINUTE);
    expect(await putAwayNow()).toBe(60);
    expect((await waiting())['sweep:dormant']).toMatchObject({ due_at: SUNDAY });
  }, 30_000);

  it('does nothing while the owner has it paused', async () => {
    const g = await idle();
    await run("INSERT INTO meta (key, value) VALUES ('dormant_paused', '1')");
    await queued();
    await sweep();
    expect(await awayAt(g)).toBeNull();
    expect((await waiting())['sweep:dormant']).toMatchObject({ due_at: SUNDAY, payload: null });
  });

  it('puts nothing away when somebody uses a group, or takes the job, right before it writes', async () => {
    const [g, h] = [await idle(), await idle()];
    const { ana } = await shared();
    await run(
      'UPDATE seats SET account_id = ?2 WHERE group_id = ?1 AND id = ?3',
      g,
      ana.account,
      CY,
    );
    await run('UPDATE seats SET account_id = NULL WHERE group_id = ?1', g);
    await queued();
    const used = beforeBatch(HOT_STATEMENTS.guardHeads, () =>
      run(
        'UPDATE groups SET head_seq = head_seq + 1, last_activity_at = ?2 WHERE id = ?1',
        g,
        LATER,
      ),
    );
    await sweep(LATER, withDb(used));
    expect([await awayAt(g), await awayAt(h)]).toEqual([null, null]);
    await sweep(LATER + MINUTE);
    expect([await awayAt(g), await awayAt(h)]).toEqual([null, LATER + MINUTE]);

    const third = await idle();
    await run("UPDATE jobs SET due_at = 5, payload = NULL WHERE id = 'sweep:dormant'");
    const taken = beforeBatch(HOT_STATEMENTS.guardHeads, () =>
      run("UPDATE jobs SET locked_until = NULL WHERE id = 'sweep:dormant'"),
    );
    expect((await sweep(LATER + 2 * MINUTE, withDb(taken))).outcomes).toEqual(['stale']);
    expect(await awayAt(third)).toBeNull();
  });
});

describe('a group that cannot be put away', () => {
  it('is left alone as one that is in use, when that happens twice in a row', async () => {
    const [g = '', h = ''] = [await idle(), await idle()].sort();
    await queued();
    let used = 0;
    const use = (): Promise<unknown> =>
      run(
        'UPDATE groups SET head_seq = head_seq + 1, last_activity_at = ?2 WHERE id = ?1',
        g,
        // Still long ago the first time, so that the sweep takes the group once more.
        (used += 1) === 1 ? 5 : LATER,
      );
    const db = beforeBatch(HOT_STATEMENTS.guardHeads, use, 2);
    const codes: string[][] = [];
    const away: unknown[][] = [];
    for (let i = 0; i < 3; i += 1) {
      const { log, outcomes } = await sweep(LATER + i * MINUTE, withDb(db));
      expect(outcomes).toEqual(['again']);
      codes.push(log.errors.map(({ code }) => code));
      away.push([await awayAt(g), await awayAt(h)]);
    }
    expect(codes).toEqual([[], ['stale_guard'], []]);
    expect(away).toEqual([
      [null, null],
      [null, null],
      [null, LATER + 2 * MINUTE],
    ]);
    expect((await waiting())['sweep:dormant']).toMatchObject({ due_at: SUNDAY, attempts: 0 });
  });

  it('is left out by a code, and those before and after it go', async () => {
    const groups: string[] = [];
    for (let i = 0; i < 5; i += 1) groups.push(await idle());
    groups.sort();
    const [, , damaged = ''] = groups;
    // An op after the head: every write to the group meets it.
    await run(
      `INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, actor_kind, state, created_at)
      SELECT o.group_id, g.head_seq + 1, 'stray', o.kind, o.entity_kind, o.entity_id, o.rev, o.actor_kind, o.state, 5
      FROM groups g JOIN ops o ON o.group_id = g.id AND o.seq = 1 WHERE g.id = ?1`,
      damaged,
    );
    const before = await stored(damaged);
    await queued();
    const codes: string[] = [];
    for (let i = 0; i < 12; i += 1)
      codes.push(...(await sweep(LATER + i * MINUTE)).log.errors.map(({ code }) => code));
    expect(codes).toEqual(['dormant_skipped']);
    expect(await stored(damaged)).toEqual(before);
    expect(await putAwayNow()).toBe(4);
    const jobs = await waiting();
    expect(jobs['sweep:dormant']).toMatchObject({ due_at: SUNDAY, payload: null, attempts: 0 });
    expect(Object.keys(jobs).filter((id) => id.startsWith('owner_alert:'))).toEqual([]);
  });
});

describe('a group that was put away', () => {
  it('comes back by its link, and its year starts again', async () => {
    const g = await idle();
    await queued();
    await sweep();
    const [back, seat] = [LATER + 89 * DAY, CY];
    given({}, back);
    expect(await peek(g)).toMatchObject({ deleted: true, restorable_until: LATER + 90 * DAY });
    await join(g, { seat, restore: true });
    const { group } = await stored(g);
    expect(group).toMatchObject({ deleted_at: null, purge_after: null, last_activity_at: back });
    expect(Object.keys(await waiting())).toEqual(['sweep:dormant']);

    // The phone that brought it back was never seen again.
    for (const [now, away] of [
      [back + 365 * DAY, null],
      [back + 366 * DAY, back + 366 * DAY],
    ] as const) {
      await run("UPDATE jobs SET due_at = 5 WHERE id = 'sweep:dormant'");
      await sweep(now);
      expect(await awayAt(g)).toBe(away);
    }
  });

  it('is erased when its 90 days are over', async () => {
    const g = await idle();
    await queued();
    await sweep();
    await run("DELETE FROM jobs WHERE id = 'sweep:dormant'");
    for (let i = 0; i < 6; i += 1) await sweep(LATER + 90 * DAY + i * MINUTE);
    expect(await stored(g)).toEqual({ group: null, seats: [], entities: [], ops: [] });
  });

  it('of a member cannot be taken by the sweep, however old', async () => {
    const { g } = await shared();
    await queued();
    await sweep(OVER + 9 * 366 * DAY);
    expect(await awayAt(g)).toBeNull();
  });
});
