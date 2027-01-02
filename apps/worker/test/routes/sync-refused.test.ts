import { env } from 'cloudflare:workers';
import { newEntityId, type PhoneOp } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { person, visitor, type Who } from '../helpers/apply';
import { dumpAll } from '../helpers/db';
import {
  adds,
  bill,
  comments,
  creates,
  op,
  puts,
  renames,
  restores,
  seatNo,
  SECRET,
  TODAY,
  undoes,
} from '../helpers/plan';
import { ANY_NAMES, given, log, sync } from '../helpers/sync';
import { makeGrant, makeGroup, makeSeat } from '../helpers/world';

const rng = seededRng(41);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);
const [S0, S1] = [seatNo(0), seatNo(1)] as const;
const NEXT = 'B'.repeat(22);

beforeEach(() => given(ANY_NAMES));
afterEach(() => overrideDeps(null));

/** What the last request read, as the database counts it. To write the count reads a row more. */
function readLast(): number {
  const { rr = 0, rw = 0 } = log.requests.at(-1) ?? {};
  return rr - rw;
}

const run = (sql: string, ...params: unknown[]): Promise<unknown> =>
  env.LEDGER.prepare(sql)
    .bind(...params)
    .run();

/** Uses up what a device may change and store today, and what it may read when told. */
const spend = ({ device }: Who, rows = 0, day = TODAY): Promise<unknown> =>
  run(
    'UPDATE devices SET ops_day = ?2, ops_n = 1000, ops_bytes = 4194304, rows_day = ?2, rows_n = ?3 WHERE id = ?1',
    device,
    day,
    rows,
  );

/** Uses up every limit that the groups have for a day. */
const fillDay = (day = TODAY): Promise<unknown> =>
  run(
    `UPDATE groups SET quota_day = ?1, quota_base_seq = head_seq - 2000, quota_bytes = 16777216,
      quota_guest_resets = 10, quota_account_resets = 20, quota_guest_deletes = 10, quota_account_deletes = 20`,
    day,
  );

/**
 * Gives every group the guests of a long life: 30 phones for each of its 21 links, of which the last is
 * the one that holds. They are the same 630 phones in all groups.
 */
async function crowd(): Promise<void> {
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 629)
      INSERT OR IGNORE INTO devices (id, secret_hash, kind, label, locale, created_at, last_seen_at, expires_at)
      SELECT 'crowd-' || i, x'00', 'guest', 'Phone', 'en', ?1, ?1, ?1 + 86400000 FROM n`,
    ).bind(TEST_EPOCH),
    env.LEDGER.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 629)
      INSERT OR IGNORE INTO guest_grants (device_id, group_id, seat_id, link_epoch, notify, created_at)
      SELECT 'crowd-' || i, g.id, ?1, 1 + i / 30, '{}', ?2 FROM n CROSS JOIN groups g`,
    ).bind(S1, TEST_EPOCH),
    env.LEDGER.prepare('UPDATE groups SET link_epoch = 21'),
  ]);
}

/** Ana in some groups that were made by hand, each with a link, and the cursors of her phone. */
async function inGroups(who: Who, n: number): Promise<string[]> {
  const groups: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const g = await makeGroup();
    const seat = await makeSeat(g, who.account === null ? {} : { account: who.account });
    if (who.account === null) await makeGrant(who.device, g, seat);
    groups.push(g);
  }
  return groups;
}

const resets = (g: string, from: string | null = SECRET): PhoneOp =>
  op('link.reset', { g, link: { from, to: NEXT } });

describe('a reset of the link that is refused anyway', () => {
  it('counts nobody: 50 of them in groups of 630 guests read no more than 50 that name another link', async () => {
    const ana = await person();
    const groups = await inGroups(ana, 50);
    await crowd();
    const cost = async (ops: PhoneOp[], code: string | null): Promise<number> => {
      const { results } = await sync(ana, { ops });
      if (code !== null)
        expect(
          new Set(results.map((result) => ('code' in result ? result.code : result.status))),
        ).toEqual(new Set([code]));
      return readLast();
    };
    const idle = await cost([], null);
    const other = await cost(
      groups.map((g) => resets(g, 'D'.repeat(22))),
      'conflict',
    );
    await fillDay();
    // The resets of the day are used up in each group.
    expect(
      await cost(
        groups.map((g) => resets(g)),
        'group_daily_cap',
      ),
    ).toBeLessThanOrEqual(other);
    // So are the changes of the device.
    await run('UPDATE groups SET quota_account_resets = 0');
    await spend(ana);
    expect(
      await cost(
        groups.map((g) => resets(g)),
        'daily_cap',
      ),
    ).toBeLessThanOrEqual(other);
    // And past the rows of its day nothing stops a request any more, so it has to stay small by itself.
    await spend(ana, 100_000);
    expect(
      await cost(
        groups.map((g) => resets(g)),
        'daily_cap',
      ),
    ).toBeLessThanOrEqual(other);
    expect(other - idle).toBeLessThanOrEqual(100);
  });

  it('that lands reads the guests of the link that ends, not those of the links before it', async () => {
    const ana = await person();
    const [g = ''] = await inGroups(ana, 1);
    await crowd();
    const before = await sync(ana);
    expect(before.results).toEqual([]);
    const idle = readLast();
    const { results } = await sync(ana, { ops: [resets(g)] });
    expect(results).toMatchObject([{ status: 200 }]);
    // 30 guests are counted, ended and looked at for their notices; 600 older ones are not.
    expect(readLast() - idle).toBeLessThan(200);
    // Only those have lost their notices: the guests of the links before were not written again.
    const { guest_grants: grants } = await dumpAll();
    const quiet = grants.filter((grant) => grant['group_id'] === g && grant['notify'] === null);
    expect(quiet.map((grant) => grant['link_epoch'])).toEqual(Array.from({ length: 30 }, () => 21));
  });
});

describe('an op that its device or its group has no room for today', () => {
  /** Ana's group with all the names it can have, a bill that was changed 300 times, and a comment on it. */
  async function old(
    names = 200,
  ): Promise<{ g: string; e: string; c: string; ana: Who; guest: Who }> {
    const [g, e, c, ana] = [newId(), newId(), newId(), await person()];
    const first = [
      { ...creates(g), id: newId() },
      adds(S1, 'Bo', { g }),
      puts(e, 0, bill(e, [S0, S1]), { g }),
      comments(c, e, { g }),
    ];
    expect((await sync(ana, { ops: first })).results.map(({ status }) => status)).toEqual([
      200, 200, 200, 200,
    ]);
    // The bill's 300 revisions are the ops 7 to 306; the comment is op 6.
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
        INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind, state, delta, created_at)
        SELECT o.group_id, 6 + i, 'edit-' || i, 'expense.put', 'expense', o.entity_id, 1 + i,
          CASE i WHEN 1 THEN 5 ELSE 5 + i END, 'account', o.state, '{}', o.created_at
        FROM n CROSS JOIN ops o WHERE o.group_id = ?1 AND o.seq = 5`,
      ).bind(g),
      env.LEDGER.prepare(
        "UPDATE entities SET rev = 301, last_seq = 306, last_op_id = 'edit-300' WHERE group_id = ?1 AND id = ?2",
      ).bind(g, e),
      env.LEDGER.prepare('UPDATE groups SET head_seq = 306 WHERE id = ?1').bind(g),
      env.LEDGER.prepare(
        `WITH RECURSIVE n (i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?3 - 1)
        INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
        SELECT ?1, printf('s%09d', i), 'Name ' || i, 'active', 4, 4, 'made-' || i, ?2 FROM n`,
      ).bind(g, TEST_EPOCH, names),
    ]);
    await crowd();
    const guest = await visitor();
    await makeGrant(guest.device, g, S1, { linkEpoch: 21 });
    return { g, e, c, ana, guest };
  }

  /** One op of every kind a phone can send, each with what it would need to land or to conflict. */
  function everyKind(g: string, e: string, c: string): PhoneOp[] {
    const [fresh, note] = [newId(), newId()];
    return [
      { ...creates(newId()), id: newId() },
      op('group.set', { g, b: 1, p: { name: 'Mine' } }),
      op('group.set', { g, b: 1, p: { defSplit: { m: 'equal', in: { seats: [S0] } } } }),
      op('group.delete', { g, b: 1 }),
      op('group.restore', { g, b: 1 }),
      adds(seatNo(500), 'Di', { g }),
      renames(S1, 1, { name: 'Bob' }, { g }),
      puts(fresh, 0, bill(fresh, [S0, S1]), { g }),
      // On a revision that is 300 behind, as the three after it.
      puts(e, 1, bill(e, [S0]), { g }),
      op('expense.delete', { g, e, b: 1 }),
      { ...undoes('expense', e, 1, 5), g },
      { ...restores('expense', e, 1, 5), g },
      comments(note, e, { g }),
      op('comment.delete', { g, e: c, b: 1 }),
      op('link.set', { g, link: { from: SECRET, to: NEXT } }),
      op('link.set', { g, link: { from: SECRET, to: null } }),
      resets(g),
    ];
  }

  /** Sends each op alone and gives the code of its answer with the rows it read above an idle sync. */
  async function walk(who: Who, ops: PhoneOp[]): Promise<[string, string, number][]> {
    await sync(who);
    const idle = readLast();
    const seen: [string, string, number][] = [];
    for (const each of ops) {
      const { results } = await sync(who, { ops: [each] });
      const [result] = results;
      const code = result !== undefined && 'code' in result ? result.code : String(result?.status);
      seen.push([each.k, code, readLast() - idle]);
    }
    return seen;
  }

  /**
   * The most rows that the refusal of one op may take, as the database counts them: its thing, the op
   * that made it what it is, its first op, the place in the list that the three are found by, and as
   * much again for what it points to: the bill of a comment, the op that an undo takes back.
   */
  const MOST = 8;

  it('is refused for at most 8 rows, whatever its kind and however old and full the group', async () => {
    const { g, e, c, ana } = await old();
    await fillDay();
    await spend(ana);
    const before = await dumpAll();
    const seen = await walk(ana, everyKind(g, e, c));
    expect(seen.map(([k, code]) => [k, code])).toEqual(
      everyKind(g, e, c).map(({ k }) => [k, 'daily_cap']),
    );
    expect(seen.filter(([, , rows]) => rows > MOST)).toEqual([]);
    expect(await dumpAll()).toEqual(before);
  });

  it('is refused for as little by the group alone, from a guest whose own day is not over', async () => {
    const { g, e, c, guest } = await old();
    await fillDay();
    // What has no limit of the group is left out: it lands, or needs a deleted group.
    const limited = everyKind(g, e, c).filter(
      (each) =>
        !['group.create', 'group.restore'].includes(each.k) &&
        !(each.k === 'link.set' && each.link.to === null),
    );
    const seen = await walk(guest, limited);
    expect(seen.map(([k, code]) => [k, code])).toEqual(
      limited.map(({ k }) => [k, 'group_daily_cap']),
    );
    expect(seen.filter(([, , rows]) => rows > MOST)).toEqual([]);
  });

  it('is refused for nothing past the rows of the day, but for a way out, which stays at 2 rows', async () => {
    const { g, e, c, ana } = await old();
    await fillDay();
    await spend(ana, 100_000);
    const seen = await walk(ana, everyKind(g, e, c));
    expect(seen.map(([, code]) => code)).toEqual(seen.map(() => 'daily_cap'));
    expect(seen.filter(([, , rows]) => rows > 2)).toEqual([]);
    expect(seen.filter(([, , rows]) => rows > 0).map(([k]) => k)).toEqual(['group.restore']);
  });

  it('still tells a phone that its op landed before, of every kind', async () => {
    const { g, e, c, ana } = await old(100);
    const [fresh, note] = [newId(), newId()];
    // Each of these lands, and is then sent again when neither the device nor the group has room.
    const landing: PhoneOp[] = [
      op('group.set', { g, b: 1, p: { name: 'Mine' } }),
      adds(seatNo(500), 'Di', { g }),
      renames(S1, 1, { name: 'Bob' }, { g }),
      puts(fresh, 0, bill(fresh, [S0, S1]), { g }),
      puts(e, 301, bill(e, [S0]), { g }),
      comments(note, e, { g }),
      op('comment.delete', { g, e: c, b: 1 }),
      resets(g),
    ];
    for (const each of landing)
      expect([each.k, (await sync(ana, { ops: [each] })).results[0]?.status]).toEqual([
        each.k,
        200,
      ]);
    await run('UPDATE seats SET status = ?2 WHERE group_id = ?1 AND id = ?3', g, 'active', S1);
    await fillDay();
    await spend(ana);
    const seen = await walk(ana, landing);
    const answers = await Promise.all(
      landing.map(async (each) => (await sync(ana, { ops: [each] })).results[0]),
    );
    expect(answers.map((answer) => [answer?.status, answer && 'replay' in answer])).toEqual(
      landing.map(() => [200, true]),
    );
    expect(seen.filter(([, , rows]) => rows > MOST)).toEqual([]);
    // What never was is told apart from what has no room: a thing that is not there.
    const missing = await walk(ana, [
      op('expense.delete', { g, e: newId(), b: 1 }),
      renames(seatNo(900), 1, { name: 'No' }, { g }),
    ]);
    expect(missing.map(([, code]) => code)).toEqual(['rejected', 'rejected']);
    expect(missing.filter(([, , rows]) => rows > MOST)).toEqual([]);
  });

  it('has all its room again on the next day, and is read in full for it', async () => {
    const { g, e, ana } = await old(100);
    // What the rows say was used up the day before.
    await fillDay('2026-10-14');
    await spend(ana, 100_000, '2026-10-14');
    const [fresh, note] = [newId(), newId()];
    const lands: PhoneOp[] = [
      puts(fresh, 0, bill(fresh, [S0, seatNo(50)]), { g }),
      adds(seatNo(500), 'Di', { g }),
      comments(note, e, { g }),
      op('group.delete', { g, b: 1 }),
      op('group.restore', { g, b: 2 }),
      resets(g),
    ];
    for (const each of lands)
      expect([each.k, (await sync(ana, { ops: [each] })).results[0]?.status]).toEqual([
        each.k,
        200,
      ]);
    // A bill on an old revision is shown what happened since, and the reset counted the 31 guests of its link.
    const { results } = await sync(ana, { ops: [puts(e, 299, bill(e, [S0]), { g })] });
    expect(results).toMatchObject([
      { status: 409, code: 'conflict', since: [{ rev: 300 }, { rev: 301 }] },
    ]);
    const { ops } = await dumpAll();
    const reset = ops.find((row) => row['group_id'] === g && row['kind'] === 'link.reset');
    expect(JSON.parse(reset?.['state'] as string)).toEqual({ le: 22, ended: 31 });
  });

  it('is refused as cheaply in a deleted group, unless the request brings the group back first', async () => {
    const { g, e, c, ana } = await old(100);
    expect((await sync(ana, { ops: [op('group.delete', { g, b: 1 })] })).results).toMatchObject([
      { status: 200 },
    ]);
    const closed = everyKind(g, e, c).filter(
      ({ k }) => !k.startsWith('group.') && !k.startsWith('link.'),
    );
    const seen = await walk(ana, closed);
    expect(seen.map(([, code]) => code)).toEqual(closed.map(() => 'rejected'));
    expect(seen.filter(([, , rows]) => rows > MOST)).toEqual([]);
    // After the op that brings it back, a bill needs every name of the group, as in any other.
    const fresh = newId();
    const { results } = await sync(ana, {
      ops: [op('group.restore', { g, b: 2 }), puts(fresh, 0, bill(fresh, [S0, seatNo(50)]), { g })],
    });
    expect(results).toMatchObject([{ status: 200 }, { status: 200 }]);
  });

  it('is refused 50 at a time, in 50 groups, for 8 rows each at most', async () => {
    const { g, e, ana } = await old();
    const groups = [g, ...(await inGroups(ana, 49))];
    await run(
      `INSERT OR IGNORE INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
      SELECT g.id, s.id, s.name, 'active', 1, 1, s.created_op_id, s.created_at
      FROM groups g CROSS JOIN seats s WHERE s.group_id = ?1 AND s.id >= 's000000002' AND g.id <> ?1`,
      g,
    );
    await fillDay();
    await spend(ana);
    await sync(ana);
    const idle = readLast();
    for (const ops of [
      // The bill is in the first group only: in the others it is missing, which costs no more.
      groups.map((at) => puts(e, 1, bill(e, [S0]), { g: at })),
      groups.map((at) => adds(seatNo(700), 'Di', { g: at })),
      groups.map((at) => renames(seatNo(7), 1, { name: 'Di' }, { g: at })),
    ]) {
      const { results } = await sync(ana, { ops });
      expect(results.filter(({ status }) => status !== 429 && status !== 422)).toEqual([]);
      expect(results.filter(({ status }) => status === 429).length).toBeGreaterThanOrEqual(1);
      expect(readLast() - idle).toBeLessThanOrEqual(50 * MOST);
    }
  });
});

describe('the groups that a phone names and is not in', () => {
  it('cost a few rows each, however many names they have, for a guest and for an account', async () => {
    const groups: string[] = [];
    for (let i = 0; i < 50; i += 1) groups.push(await makeGroup());
    await run(
      `WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 199)
      INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
      SELECT g.id, printf('s%09d', i), 'Name ' || i, 'active', 1, 1, 'made-' || i, ?1
      FROM n CROSS JOIN groups g WHERE g.id IN (SELECT value FROM json_each(?2))`,
      TEST_EPOCH,
      JSON.stringify(groups),
    );
    const cursors = Object.fromEntries(groups.map((g) => [g, 3]));
    for (const who of [await visitor(), await person()]) {
      // Past the rows of its day too, since a sync is never refused for them: then for 10 of them.
      for (const [rows, most] of [
        [0, 50],
        [100_000, 10],
      ] as const) {
        await spend(who, rows);
        await sync(who);
        const idle = readLast();
        const { gone } = await sync(who, { cursors });
        expect(gone).toHaveLength(most);
        expect(readLast() - idle).toBeLessThanOrEqual(most * 4);
      }
    }
  });
});
