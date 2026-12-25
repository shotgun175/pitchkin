import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { newEntityId, type OpResult, type PhoneOp } from '@pitchkin/engine';
import { NAMES, seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { deviceAlias } from '../../src/auth/alias';
import { DbError } from '../../src/db/errors';
import type { Db, Stmt } from '../../src/ports/db';
import { apply, interrupted, person, stored, visitor, type Who } from '../helpers/apply';
import { dumpAll, ledger } from '../helpers/db';
import { recordingDb } from '../helpers/fakes';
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
  undoes,
} from '../helpers/plan';
import { makeGrant } from '../helpers/world';

const rng = seededRng(9);
const clock = testClock(TEST_EPOCH);
/** A new id, different in every test. */
const newId = (): string => newEntityId(clock, rng);
const [S0, S1] = [seatNo(0), seatNo(1)] as const;

/** Ana's new group with a second name, a bill at seq 5 and a guest who holds that name. */
async function started(): Promise<{ g: string; e: string; ana: Who; guest: Who }> {
  const [g, e, ana] = [newId(), newId(), await person()];
  const { results } = await apply(ana, [
    { ...creates(g), id: newId() },
    adds(S1, 'Bo', { g }),
    puts(e, 0, bill(e, [S0, S1]), { g }),
  ]);
  expect(statuses(results)).toEqual([200, 200, 200]);
  return { g, e, ana, guest: await visitor(g, S1) };
}

/** The statuses of results. */
const statuses = (results: readonly OpResult[]): number[] => results.map(({ status }) => status);

/** The names of the statements of some calls. */
const namesOf = (calls: readonly (readonly Stmt[])[]): string[][] => {
  const names = new Map(Object.entries(HOT_STATEMENTS).map(([name, sql]) => [sql, name]));
  return calls.map((stmts) => stmts.map(({ sql }) => names.get(sql as never) ?? sql));
};

describe('applying ops', () => {
  it('reads the heads first, then what the ops are about, then the names, then writes', async () => {
    const { g, e, ana } = await started();
    const db = recordingDb(ledger());
    const c = newId();
    const ops = [
      puts(e, 1, bill(e, [S0, S1], { tot: 600 }), { g }),
      comments(c, e, { g }),
      op('group.delete', { g, b: 1 }),
    ];
    const { results, heads } = await apply(ana, ops, { db });
    expect(statuses(results)).toEqual([200, 200, 200]);
    const [first, second, third, fourth, ...others] = namesOf(db.calls);
    expect(first).toEqual(['membership']);
    expect(second).toEqual(['writeEntities', 'writeGroups']);
    // The names of a group are read only for an op that nothing else refuses.
    expect(third).toEqual(['writeSeats']);
    expect(fourth?.[0]).toBe('guardHeads');
    expect(others).toEqual([]);
    expect(heads.get(g)).toMatchObject({ head_seq: 8, deleted_at: TEST_EPOCH });
    const { group, entities, ops: log } = await stored(g);
    expect(group).toMatchObject({ head_seq: 8, rev: 2, last_seq: 8, deleted_at: TEST_EPOCH });
    expect(entities.find(({ id }) => id === c)).toMatchObject({ parent_id: e, kind: 'comment' });
    expect(log.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const { results: jobs } = await env.LEDGER.prepare('SELECT * FROM jobs WHERE group_id = ?1')
      .bind(g)
      .all();
    expect(jobs).toMatchObject([{ id: `purge_group:${g}`, due_at: TEST_EPOCH + 7_776_000_000 }]);
  });

  it('plans a third time when the second one asks for something else', async () => {
    const { g, ana } = await started();
    const db = recordingDb(ledger());
    const reset = op('link.reset', { g, link: { from: SECRET, to: 'B'.repeat(22) } });
    const { results } = await apply(ana, [adds(seatNo(2), 'Cy', { g }), reset], { db });
    expect(statuses(results)).toEqual([200, 200]);
    // The guests are counted only once the reset is known to land.
    const [, , names, guests, writes] = namesOf(db.calls);
    expect([names, guests]).toEqual([['writeSeats'], ['grantCounts']]);
    expect(writes?.[0]).toBe('guardHeads');
  });

  it('reads nothing of a group the caller is not in, and nothing at all for no op', async () => {
    const { g, e } = await started();
    const stranger = await person('Eve');
    const db = recordingDb(ledger());
    const { results } = await apply(stranger, [puts(e, 1, bill(e, [S0]), { g })], { db });
    expect(statuses(results)).toEqual([404]);
    expect(namesOf(db.calls)).toEqual([['membership']]);
    expect((await apply(stranger, [])).usage.queries).toBe(1);
  });

  it('counts the ops it wrote and the groups it made, and neither for a replay', async () => {
    const [g, ana] = [newId(), await person()];
    const ops = [{ ...creates(g), id: newId() }, adds(S1, 'Bo', { g })];
    const first = await apply(ana, ops);
    expect(first.counts).toEqual({ ops: 4, groups: 1 });
    expect(first.created).toEqual([g]);
    expect(first.members.map((member) => [member.g, member.seatId, member.via])).toEqual([
      [g, S0, 'account'],
    ]);
    const again = await apply(ana, ops);
    expect(again.results).toEqual(first.results.map((result) => ({ ...result, replay: 1 })));
    expect(again.counts).toEqual({});
    // Its pull starts from the first op again, like the first time.
    expect(again.created).toEqual([g]);
    expect((await stored(g)).ops).toHaveLength(4);
  });

  it('writes its phone under another alias in each group', async () => {
    const [ana, g, h] = [await person(), newId(), newId()];
    const ops = [g, h].flatMap((id) => [
      { ...creates(id), id: newId() },
      adds(S1, 'Bo', { g: id }),
    ]);
    expect(statuses((await apply(ana, ops)).results)).toEqual([200, 200, 200, 200]);
    const more = [g, h].map((id) => adds(seatNo(2), 'Cy', { g: id }));
    expect(statuses((await apply(ana, more)).results)).toEqual([200, 200]);
    for (const id of [g, h]) {
      const alias = await deviceAlias(id, ana.device);
      const written = (await stored(id)).ops.map(({ device_id }) => device_id);
      expect(written).toEqual(Array.from({ length: 5 }, () => alias));
    }
  });

  it('counts the names of a group before a delete that gives one of them a balance', async () => {
    const [ana, g, e, f] = [await person(), newId(), newId(), newId()];
    // Two bills that cancel each other for S1, who is removed then.
    await apply(ana, [
      { ...creates(g), id: newId() },
      adds(S1, 'Bo', { g }),
      adds(seatNo(2), 'Cy', { g }),
      puts(e, 0, bill(e, [S1, seatNo(2)]), { g }),
      puts(f, 0, bill(f, [S1, seatNo(2)], { pay: [{ s: seatNo(2), a: 1_000 }] }), { g }),
    ]);
    const fill = (n: number, from: number): Promise<unknown> =>
      env.LEDGER.prepare(
        `INSERT INTO seats (group_id, id, name, status, last_seq, created_seq, created_op_id, created_at)
        SELECT ?1, 't' || printf('%09d', value), 'Di', 'active', 1, 1, 'op-1', 1 FROM json_each(?2)`,
      )
        .bind(g, JSON.stringify(Array.from({ length: n }, (_, i) => from + i)))
        .run();
    await env.LEDGER.prepare("UPDATE seats SET status = 'removed' WHERE group_id = ?1 AND id = ?2")
      .bind(g, S1)
      .run();
    await fill(198, 0);
    const away = op('expense.delete', { g, e: f, b: 1 });
    expect((await apply(ana, [away])).results).toMatchObject([{ reason: 'seat_cap' }]);
    await env.LEDGER.prepare("DELETE FROM seats WHERE group_id = ?1 AND id = 't000000000'")
      .bind(g)
      .run();
    expect(statuses((await apply(ana, [away])).results)).toEqual([200]);
  });

  it('takes at most 16 statements for 50 ops', async () => {
    const { g, e, ana } = await started();
    const ops: PhoneOp[] = Array.from({ length: 48 }, () => newId()).map((id) =>
      puts(id, 0, bill(id, [S0, S1]), { g }),
    );
    ops.push(puts(e, 1, bill(e, [S0]), { g }), op('group.delete', { g, b: 1 }));
    const { results, usage } = await apply(ana, ops);
    expect(new Set(statuses(results))).toEqual(new Set([200]));
    expect(usage.queries).toBeLessThanOrEqual(16);
  });

  it('finds an account that holds a name as a guest, and gives its device the caps of an account', async () => {
    const { g } = await started();
    const bo = await person('Bo');
    await makeGrant(bo.device, g, S1);
    const add = adds(seatNo(2), 'Cy', { g });
    expect(statuses((await apply(bo, [add], { opsToday: 999 })).results)).toEqual([200]);
    const late = await apply(bo, [adds(seatNo(3), 'Di', { g })], { opsToday: 1_000 });
    expect(statuses(late.results)).toEqual([429]);
    expect((await stored(g)).ops.at(-1)).toMatchObject({ actor_kind: 'guest', actor_seat_id: S1 });
    // The setting that widens the daily caps in tests widens these too.
    const wide = { opsToday: 1_000, capScale: 100 };
    const more = await apply(bo, [adds(seatNo(3), 'Di', { g })], wide);
    expect(statuses(more.results)).toEqual([200]);
  });
});

describe('what a day of changes stores', () => {
  /** The bytes of the JSON text of the ops of a group from a seq on. */
  const bytesOf = async (g: string, from: number): Promise<unknown> =>
    env.LEDGER.prepare(
      `SELECT sum(octet_length(state) + coalesce(octet_length(patch), 0) + coalesce(octet_length(delta), 0)) AS n
      FROM ops WHERE group_id = ?1 AND seq >= ?2`,
    )
      .bind(g, from)
      .first('n');

  it('is counted in bytes for the device and for the group, whatever each op is', async () => {
    const { g, e, ana, guest } = await started();
    const mine = await bytesOf(g, 1);
    const ops = [
      puts(e, 1, { ...bill(e, [S0, S1], { tot: 600 }), notes: '\u{20AC}'.repeat(500) }, { g }),
      op('expense.delete', { g, e, b: 2 }),
      op('undo', { g, ek: 'expense', e, b: 3, u: 7 }),
      op('version.restore', { g, ek: 'expense', e, b: 4, u: 5 }),
      op('group.set', { g, b: 1, p: { name: 'Caf\u{E9}' } }),
    ];
    expect(statuses((await apply(guest, ops)).results)).toEqual([200, 200, 200, 200, 200]);
    const theirs = (await bytesOf(g, 6)) as number;
    expect(theirs).toBeGreaterThan(3_000);
    const counted = async (id: string): Promise<unknown> =>
      env.LEDGER.prepare('SELECT ops_bytes FROM devices WHERE id = ?1').bind(id).first('ops_bytes');
    expect([await counted(ana.device), await counted(guest.device)]).toEqual([mine, theirs]);
    const { group } = await stored(g);
    expect(group).toMatchObject({ quota_bytes: (mine as number) + theirs });
  });

  it('has caps that the setting for tests widens', async () => {
    const { g, ana } = await started();
    const full = { bytesToday: 4_194_304 };
    const add = adds(seatNo(2), 'Cy', { g });
    expect((await apply(ana, [add], full)).results).toMatchObject([{ code: 'daily_cap' }]);
    const wide = await apply(ana, [add], { ...full, capScale: 100 });
    expect(statuses(wide.results)).toEqual([200]);
    await env.LEDGER.prepare('UPDATE groups SET quota_bytes = 16777216 WHERE id = ?1')
      .bind(g)
      .run();
    const next = adds(seatNo(3), 'Di', { g });
    expect((await apply(ana, [next])).results).toMatchObject([{ code: 'group_daily_cap' }]);
    expect(statuses((await apply(ana, [next], { capScale: 100 })).results)).toEqual([200]);
  });
});

describe('two phones at once', () => {
  it('both land: the second is planned again on what the first left', async () => {
    const { g, ana, guest } = await started();
    const [a, b] = [newId(), newId()];
    const other = (): Promise<unknown> => apply(guest, [puts(a, 0, bill(a, [S1]), { g })]);
    const db = recordingDb(interrupted(other, 1));
    const { results, errors } = await apply(ana, [puts(b, 0, bill(b, [S0]), { g })], { db });
    expect(results).toMatchObject([{ status: 200, seq: 7, rev: 1 }]);
    const names = namesOf(db.calls);
    // The memberships are read again too, heads first.
    expect(names.map(([name]) => name)).toEqual([
      'membership',
      'writeEntities',
      'writeSeats',
      'guardHeads',
      'membership',
      'writeEntities',
      'writeSeats',
      'guardHeads',
    ]);
    expect(errors).toEqual([]);
    expect((await stored(g)).ops.map(({ entity_id }) => entity_id).slice(-2)).toEqual([a, b]);
  });

  it('are told to come back when it happens twice, and leave nothing of the second', async () => {
    const { g, e, ana, guest } = await started();
    const b = newId();
    const replayed = puts(newId(), 0, {}, { g });
    const bills = [newId(), newId()];
    await apply(ana, [{ ...replayed, s: bill((replayed as { e: string }).e, [S0]) } as PhoneOp]);
    const other = (): Promise<unknown> => {
      const id = bills.pop() as string;
      return apply(guest, [puts(id, 0, bill(id, [S1]), { g })]);
    };
    const ops = [
      puts(b, 0, bill(b, [S0]), { g }),
      adds(seatNo(5), ' ', { g }),
      replayed,
      puts(e, 9, bill(e, [S0]), { g }),
    ];
    const { results, counts, errors } = await apply(ana, ops, { db: interrupted(other, 2) });
    expect(results).toMatchObject([
      { status: 409, code: 'busy' },
      // Refused after an op that did not land in the end: nobody can say yet whether that was right.
      { status: 409, code: 'busy' },
      { status: 200, replay: 1 },
      { status: 409, code: 'busy' },
    ]);
    expect(results[0]).toEqual({ id: ops[0]?.id, status: 409, code: 'busy' });
    expect(counts).toEqual({});
    // One line in the log says which of the two it was, and holds no id.
    expect(errors).toEqual([{ rid: 'ray-1', name: 'InternalError', code: 'stale_guard' }]);
    const { ops: log, group } = await stored(g);
    expect(log.some(({ entity_id }) => entity_id === b)).toBe(false);
    expect(group?.['head_seq']).toBe(log.length);
  });

  /** Applies ops to Ana's groups while somebody else writes to the first of them each time. */
  async function applyStale(
    { g, ana, guest }: { g: string; ana: Who; guest: Who },
    ops: PhoneOp[],
    applying: { opsToday?: number } = {},
  ): Promise<OpResult[]> {
    const other = (): Promise<unknown> => {
      const id = newId();
      return apply(guest, [puts(id, 0, bill(id, [S1]), { g })]);
    };
    const { results } = await apply(ana, ops, { ...applying, db: interrupted(other, 2) });
    return results;
  }
  const BUSY = { status: 409, code: 'busy' };

  it('are not refused for what another op of the request would have done', async () => {
    const { g, e, ana, guest } = await started();
    const phones = { g, ana, guest };
    const c = newId();
    const bills = [newId(), newId()] as const;
    const away = op('group.delete', { g, b: 1 });
    const [first] = bills;
    expect(
      await applyStale(phones, [away, puts(first, 0, bill(first, [S0]), { g })]),
    ).toMatchObject([BUSY, BUSY]);
    const gone = op('expense.delete', { g, e, b: 1 });
    expect(await applyStale(phones, [gone, comments(c, e, { g })])).toMatchObject([BUSY, BUSY]);
    // What comes before every op that would have landed, or is of another group, stands.
    const H = newId();
    await apply(ana, [{ ...creates(H), id: newId() }]);
    const noName = (group: string): PhoneOp => adds(seatNo(7), ' ', { g: group });
    const [early, late] = [noName(g), adds(seatNo(8), ' ', { g })];
    const other = noName(H);
    expect(await applyStale(phones, [early, gone, late, other])).toMatchObject([
      { status: 422, code: 'name_invalid' },
      BUSY,
      BUSY,
      { status: 422, code: 'name_invalid' },
    ]);
    expect((await stored(g)).group).toMatchObject({ deleted_at: null });
  });

  it('do not end the day of a phone with an op that did not land', async () => {
    const { g, ana, guest } = await started();
    const H = newId();
    await apply(ana, [{ ...creates(H), id: newId() }]);
    const [here, there] = [adds(seatNo(5), 'Di', { g }), adds(seatNo(5), 'Di', { g: H })];
    const phones = { g, ana, guest };
    expect(await applyStale(phones, [here, there], { opsToday: 999 })).toEqual([
      { id: here.id, ...BUSY },
      { id: there.id, ...BUSY },
    ]);
    // The same for a new group and what is to be in it.
    const N = newId();
    const inNew = [{ ...creates(N), id: newId() }, adds(S1, 'Bo', { g: N })];
    expect(await applyStale(phones, [here, ...inNew], { opsToday: 999 })).toMatchObject([
      BUSY,
      BUSY,
      BUSY,
    ]);
    // A day that was over before is over.
    expect(await applyStale(phones, [here, there], { opsToday: 1_000 })).toMatchObject([
      { status: 429 },
      { status: 429 },
    ]);
  });

  it('say in the log when a key keeps refusing the write', async () => {
    const { g, ana } = await started();
    const inner = ledger();
    const db: Db = {
      ...inner,
      batch: (stmts) =>
        stmts[0]?.sql === HOT_STATEMENTS.guardHeads
          ? Promise.reject(new DbError('unique'))
          : inner.batch(stmts),
    };
    const before = await dumpAll();
    const { results, errors } = await apply(ana, [adds(seatNo(2), 'Cy', { g })], { db });
    expect(results).toMatchObject([{ status: 409, code: 'busy' }]);
    expect(errors).toEqual([{ rid: 'ray-1', name: 'InternalError', code: 'stale_unique' }]);
    expect(await dumpAll()).toEqual(before);
  });

  it('that send the same op get one answer: the second is the replay of the first', async () => {
    const { g, ana, guest } = await started();
    const b = newId();
    const same = puts(b, 0, bill(b, [S0]), { g });
    const db = interrupted(() => apply(guest, [same]), 1);
    const { results } = await apply(ana, [same], { db });
    expect(results).toEqual([{ id: same.id, status: 200, seq: 6, rev: 1, replay: 1 }]);
    // The same for a new group, whose key is all that guards it.
    const first = { ...creates(newId()), id: newId() };
    const both = await Promise.all([apply(ana, [first]), apply(ana, [first])]);
    expect(both.map((each) => each.results[0]?.status)).toEqual([200, 200]);
    expect(both.filter(({ results: [one] }) => one && 'replay' in one)).toHaveLength(1);
    expect((await stored(first.g)).ops).toHaveLength(3);
  });

  describe('that change one name, the other between two reads of the first', () => {
    const [ADDED, CHANGED] = [4, 6] as const;
    /** What the first phone does to the name, and what it hears when the other one was quicker. */
    const CASES: [string, (g: string) => PhoneOp, object][] = [
      ['renames it', (g) => renames(S1, 2, { name: 'Bea' }, { g }), { status: 409 }],
      ['puts it in a household', (g) => renames(S1, 2, { hh: S0 }, { g }), { status: 200, rev: 4 }],
      ['undoes a change', (g) => ({ ...undoes('seat', S1, 2, CHANGED), g }), { status: 409 }],
      ['restores it', (g) => ({ ...restores('seat', S1, 2, ADDED), g }), { status: 409 }],
    ];
    const READS = ['writeSeatsAt', 'opsAt', 'writeSeats'] as const;

    it.each(
      CASES.flatMap(([what, make, want]) => READS.map((at) => [what, at, make, want] as const)),
    )('the first %s, the other renames it before %s', async (_, at, make, want) => {
      const { g, ana, guest } = await started();
      await apply(ana, [renames(S1, 1, { name: 'Bob' }, { g })]);
      const other = async (): Promise<void> => {
        const { results } = await apply(guest, [renames(S1, 2, { name: 'Ben' }, { g })]);
        expect(statuses(results)).toEqual([200]);
      };
      const db = interrupted(other, 1, HOT_STATEMENTS[at]);
      const { results, errors } = await apply(ana, [make(g)], { db });
      expect(results).toMatchObject([want]);
      expect(errors).toEqual([]);
      const { group, seats, ops } = await stored(g);
      expect(seats.find(({ id }) => id === S1)).toMatchObject({ name: 'Ben' });
      expect(group?.['head_seq']).toBe(ops.length);
    });

    it.each(['the same op', 'another op'])(
      'the first adds one, and %s adds it before the names are read',
      async (which) => {
        const { g, ana } = await started();
        const S2 = seatNo(2);
        const add = adds(S2, 'Cy', { g });
        const quick = which === 'the same op' ? add : adds(S2, 'Di', { g });
        const db = interrupted(() => apply(ana, [quick]), 1, HOT_STATEMENTS.writeSeats);
        const { results, errors } = await apply(ana, [add], { db });
        expect(results).toMatchObject([
          quick === add ? { status: 200, seq: 6, replay: 1 } : { status: 422, reason: 'id_taken' },
        ]);
        expect(errors).toEqual([]);
        expect((await stored(g)).ops).toHaveLength(6);
      },
    );

    it('the first changes one that is not there yet, the other adds it before the names are read', async () => {
      const { g, ana, guest } = await started();
      const S2 = seatNo(2);
      const other = (): Promise<unknown> => apply(guest, [adds(S2, 'Cy', { g })]);
      const db = interrupted(other, 1, HOT_STATEMENTS.writeSeats);
      const ops = [renames(S2, 1, { name: 'Di' }, { g }), adds(seatNo(3), 'Eve', { g })];
      const { results, errors } = await apply(ana, ops, { db });
      // Everything is planned anew on what the other one left.
      expect(statuses(results)).toEqual([200, 200]);
      expect(errors).toEqual([]);
      expect((await stored(g)).seats.map(({ name }) => name)).toEqual(['Ana', 'Bo', 'Di', 'Eve']);
    });
  });

  it('do not plan again when that could pass the queries of one request', async () => {
    const { g, ana, guest } = await started();
    const a = newId();
    const other = (): Promise<unknown> => apply(guest, [puts(a, 0, bill(a, [S1]), { g })]);
    const late = await apply(ana, [adds(seatNo(2), 'Cy', { g })], {
      db: interrupted(other, 1),
      maxQueries: 20,
    });
    expect(late.results).toMatchObject([{ status: 409, code: 'busy' }]);
    expect(late.usage.queries).toBeLessThan(20);
  });
});

describe('a name that was changed very often', () => {
  /** Adds revisions 2 to n of a seat, written as the ledger would hold them. */
  async function renamed(g: string, seat: string, n: number): Promise<void> {
    const { group, seats } = await stored(g);
    const head = group?.['head_seq'] as number;
    const last = seats.find(({ id }) => id === seat)?.last_seq as number;
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        `INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind,
          state, patch, created_at)
        SELECT ?1, ?2 + c.value - 1, ?1 || '-' || ?3 || '-' || c.value, 'seat.set', 'seat', ?3, c.value,
          CASE c.value WHEN 2 THEN ?4 ELSE ?2 + c.value - 2 END, 'guest', ?5, ?6, ?7
        FROM json_each(?8) AS c`,
      ).bind(
        g,
        head,
        seat,
        last,
        '{"name":"Bo","st":"active"}',
        '{"hh":null}',
        TEST_EPOCH,
        JSON.stringify(Array.from({ length: n - 1 }, (_, i) => i + 2)),
      ),
      env.LEDGER.prepare(
        'UPDATE seats SET rev = ?3, last_seq = ?4 WHERE group_id = ?1 AND id = ?2',
      ).bind(g, seat, n, head + n - 1),
      env.LEDGER.prepare('UPDATE groups SET head_seq = ?2 WHERE id = ?1').bind(g, head + n - 1),
    ]);
  }

  it('is still found to be the one an op added, also beside another', async () => {
    const [g, ana, S2] = [newId(), await person(), seatNo(2)];
    const [one, two] = [adds(S1, 'Bo', { g }), adds(S2, 'Cy', { g })];
    await apply(ana, [{ ...creates(g), id: newId() }, one, two]);
    await renamed(g, S1, 900);
    await renamed(g, S2, 5);
    const before = await dumpAll();
    const { results, usage } = await apply(ana, [one, two]);
    expect(results).toEqual([
      { id: one.id, status: 200, seq: 4, rev: 1, replay: 1 },
      { id: two.id, status: 200, seq: 5, rev: 1, replay: 1 },
    ]);
    expect(usage.queries).toBe(2);
    const taken = await apply(ana, [adds(S1, 'Di', { g }), adds(S2, 'Di', { g })]);
    expect(taken.results).toMatchObject([{ reason: 'id_taken' }, { reason: 'id_taken' }]);
    expect(await dumpAll()).toEqual(before);
  });

  it('is not merged into when part of what happened is out of sight, also beside another', async () => {
    const [g, ana, S2] = [newId(), await person(), seatNo(2)];
    await apply(ana, [
      { ...creates(g), id: newId() },
      adds(S1, 'Bo', { g }),
      adds(S2, 'Cy', { g }),
    ]);
    await renamed(g, S1, 900);
    await renamed(g, S2, 5);
    // Nobody touched a name since, but only of the second one is that known.
    const { results } = await apply(ana, [
      renames(S1, 1, { name: 'Eve' }, { g }),
      renames(S2, 1, { name: 'Di' }, { g }),
    ]);
    expect(results).toMatchObject([
      { status: 409, code: 'conflict', more: 1, head: { rev: 900 } },
      { status: 200, rev: 6 },
    ]);
    const { since } = results[0] as { since: { rev: number }[] };
    expect(since).toHaveLength(100);
    expect(since[0]?.rev).toBeGreaterThan(2);
    expect((await stored(g)).seats.map(({ name }) => name)).toEqual(['Ana', 'Bo', 'Di']);
  });

  it('has its first op at hand, however long its history is', async () => {
    const [g, ana] = [newId(), await person()];
    const add = adds(S1, NAMES[0] ?? 'Bo', { g });
    await apply(ana, [{ ...creates(g), id: newId() }, add]);
    await renamed(g, S1, 3_000);
    const { results, usage } = await apply(ana, [add]);
    expect(results).toEqual([{ id: add.id, status: 200, seq: 4, rev: 1, replay: 1 }]);
    // The groups of the caller, and the names of this one.
    expect(usage).toMatchObject({ queries: 2 });
    expect(usage.rowsRead).toBeLessThan(20);
  });
});

describe('what an edit reads', () => {
  it('is no chain when it was made before the group was restored, but the op of a name', async () => {
    const { g, e, ana } = await started();
    await apply(ana, [puts(e, 1, bill(e, [S0]), { g }), renames(S1, 1, { name: 'Zoe' }, { g })]);
    const read = async (edits: PhoneOp[]) => {
      const db = recordingDb(ledger());
      const { results } = await apply(ana, edits, { db });
      return { results, names: namesOf(db.calls).flat() };
    };
    const behind = (ep: number): PhoneOp[] => [
      puts(e, 1, bill(e, [S1]), { g, ep }),
      renames(S1, 1, { name: 'Eve' }, { g, ep }),
    ];
    const now = await read(behind(1));
    expect(now.names).toContain('sinceBase');
    const old = await read(behind(9));
    expect(old.names).not.toContain('sinceBase');
    for (const { results } of [now, old])
      expect(results).toMatchObject([
        { status: 409, head: { entity_id: e, rev: 2 } },
        { status: 409, head: { entity_id: S1, rev: 2, state: { name: 'Zoe' } } },
      ]);
    // Ahead of the name there is no chain either.
    expect((await read([renames(S1, 5, { name: 'Eve' }, { g })])).results).toMatchObject([
      { status: 409, head: { entity_id: S1, rev: 2 } },
    ]);
  });

  it('is the same with an old epoch, plus one row for a name', async () => {
    const { g, e, ana } = await started();
    const c = newId();
    await apply(ana, [comments(c, e, { g })]);
    const cost = async (edit: PhoneOp, ep: number): Promise<number> => {
      // Nothing is written, so that both times see the same rows.
      const reads: number[] = [];
      const inner = ledger();
      const db: Db = {
        ...inner,
        batch: async (stmts) => {
          if (stmts[0]?.sql === HOT_STATEMENTS.guardHeads) throw new DbError('other');
          const results = await inner.batch(stmts);
          reads.push(...results.map(({ rowsRead }) => rowsRead));
          return results;
        },
        all: async (sql, ...params) => {
          const { rows, rowsRead } = await inner.run(sql, ...params);
          reads.push(rowsRead);
          return rows as never;
        },
      };
      await apply(ana, [{ ...edit, ep }], { db }).catch(() => undefined);
      return reads.reduce((sum, n) => sum + n, 0);
    };
    // A name's op is one row more, and the list that names it counts as another.
    const edits: [PhoneOp, number][] = [
      [puts(e, 1, bill(e, [S0]), { g }), 0],
      [op('expense.delete', { g, e, b: 1 }), 0],
      [op('comment.delete', { g, e: c, b: 1 }), 0],
      [op('group.delete', { g, b: 1 }), 0],
      [op('group.set', { g, b: 1, p: { name: 'Cabin' } }), 0],
      [op('seat.set', { g, e: S1, b: 1, p: { name: 'Eve' } }), 2],
      [op('undo', { g, ek: 'expense', e, b: 1, u: 5 }), 0],
      [op('version.restore', { g, ek: 'seat', e: S1, b: 1, u: 4 }), 2],
    ];
    for (const [edit, more] of edits) {
      const [right, wrong] = [await cost(edit, 1), await cost(edit, 2)];
      expect(right, edit.k).toBeGreaterThan(0);
      expect(wrong, edit.k).toBeLessThanOrEqual(right + more);
    }
  });
});
