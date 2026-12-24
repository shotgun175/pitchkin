import { env } from 'cloudflare:workers';
import { balancesOf, foldOps, newEntityId, type OpResult, type PhoneOp } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { omit } from '../../src/write/omit';
import { apply, person, stored, visitor } from '../helpers/apply';
import { dumpAll } from '../helpers/db';
import {
  adds,
  ana,
  bill,
  comments,
  creates,
  G,
  guest,
  op,
  puts,
  refused,
  renames,
  restores,
  seatNo,
  startedGroup,
  type Tables,
  TRIP,
  undoes,
  uuid,
} from '../helpers/plan';
import { checkRows } from '../helpers/story';
import { given, rowIn, sync } from '../helpers/sync';
import { makeGrant } from '../helpers/world';

beforeEach(() => given());
afterEach(() => overrideDeps(null));

const [E, F, C] = [uuid(1), uuid(2), uuid(3)];
const [S0, S1, S2] = [seatNo(0), seatNo(1), seatNo(2)] as const;

/** A group with a bill at seq 6. */
function billed(): Tables {
  const tables = startedGroup();
  tables.one(ana, puts(E, 0, bill(E, [S0, S1])));
  return tables;
}
/** The bill with another total. */
const costing = (tot: number): object => bill(E, [S0, S1], { tot });
/** The balances of the bill at a total. */
const owing = (tot: number): object => ({ USD: { [S0]: tot / 2, [S1]: -tot / 2 } });
/** Checks that the balances are those of the log. */
const matchLog = (tables: Tables): void =>
  expect(tables.balances()).toEqual(balancesOf(foldOps(G, tables.logOf(G))));
const reasonOf = (result: OpResult): unknown =>
  'reason' in result ? result.reason : result.status;

describe('an undo', () => {
  it('of a new bill deletes it, and its own undo brings the bill and its money back', () => {
    const tables = billed();
    const { results, writes } = tables.send(guest(), [undoes('expense', E, 1, 6)]);
    expect(results).toMatchObject([{ status: 200, seq: 7, rev: 2 }]);
    expect(writes.ops).toMatchObject([
      { kind: 'undo', entity_kind: 'expense', undoes_seq: 6, prev_seq: 6, state: '{"del":1}' },
    ]);
    expect(writes.ops[0]?.patch).toBeNull();
    expect(tables.balances()).toEqual({});
    const again = undoes('expense', E, 2, 7);
    expect(tables.one(ana, again)).toMatchObject({ status: 200, seq: 8, rev: 3 });
    expect(tables.balances()).toEqual(owing(1_000));
    expect(tables.logOf(G).at(-1)?.state).toEqual(tables.at(G, 6).state);
    expect(refused(tables, again)).toMatchObject({ status: 200, seq: 8, replay: 1 });
    // The same id for the undo of another op was never this one.
    const other = { ...undoes('expense', E, 2, 6), id: again.id };
    expect(refused(tables, other)).toMatchObject({ status: 422, reason: 'id_taken' });
    matchLog(tables);
  });

  it('of an edit or of a deletion goes back by one', () => {
    const tables = billed();
    tables.one(ana, puts(E, 1, costing(600)));
    tables.one(ana, undoes('expense', E, 2, 7));
    expect(tables.balances()).toEqual(owing(1_000));
    tables.one(ana, op('expense.delete', { e: E, b: 3 }));
    expect(tables.balances()).toEqual({});
    tables.one(ana, undoes('expense', E, 4, 9));
    expect(tables.balances()).toEqual(owing(1_000));
    matchLog(tables);
  });

  it('is for the last op alone', () => {
    const tables = billed();
    tables.one(ana, puts(E, 1, costing(600)));
    const late = { status: 409, code: 'conflict', head: { seq: 7 } };
    expect(refused(tables, undoes('expense', E, 1, 6))).toMatchObject({
      ...late,
      since: [{ seq: 7 }],
    });
    // The right revision, but another op than the one the person saw.
    expect(refused(tables, undoes('expense', E, 2, 6))).toMatchObject({ ...late, since: [] });
    expect(refused(tables, undoes('seat', S1, 1, 5))).toMatchObject({
      status: 409,
      head: { seq: 4 },
    });
  });

  it('is not for what is final, nor for a new group or a new name', () => {
    const tables = startedGroup();
    const final = { status: 422, code: 'rejected', reason: 'not_undoable' };
    expect(refused(tables, undoes('group', G, 1, 1))).toMatchObject(final);
    expect(refused(tables, undoes('seat', S1, 1, 4))).toMatchObject(final);
    expect(refused(tables, undoes('seat', S0, 2, 3))).toMatchObject(final);
    tables.send(ana, [op('group.delete', { b: 1 })]);
    tables.send(ana, [op('group.restore', { b: 2 })]);
    expect(refused(tables, undoes('group', G, 3, 7))).toMatchObject(final);
    // Kinds that later parts of the app write.
    for (const kind of ['seat.remove', 'seat.merge', 'seat.forget']) {
      const other = startedGroup();
      const head = { ...other.at(G, 4), kind, prev_seq: 4, seq: 6, rev: 2 };
      other.ops.set(G, [...other.logOf(G), head as never]);
      other.changeSeat(S1, { rev: 2, last_seq: 6 });
      expect(refused(other, undoes('seat', S1, 2, 6)), kind).toMatchObject(final);
    }
  });

  it('of a comment, and of its deletion, needs the bill to be there', () => {
    const tables = billed();
    tables.one(ana, comments(C, E));
    tables.one(ana, undoes('comment', C, 1, 7));
    expect(tables.entities.get(`${G}/${C}`)).toMatchObject({ deleted: true, parentId: E });
    expect(tables.one(ana, undoes('comment', C, 2, 8))).toMatchObject({ status: 200, rev: 3 });
    tables.one(ana, op('comment.delete', { e: C, b: 3 }));
    tables.one(ana, op('expense.delete', { e: E, b: 1 }));
    for (const back of [undoes('comment', C, 4, 10), restores('comment', C, 4, 7)])
      expect(refused(tables, back)).toMatchObject({ reason: 'target_missing' });
  });

  it('of settings and of a name takes back only what a person may change', () => {
    const tables = startedGroup();
    tables.one(ana, op('group.set', { b: 1, p: { name: 'Lake', simp: 1 } }));
    tables.one(ana, undoes('group', G, 2, 6));
    expect(tables.logOf(G).at(-1)?.state).toEqual(TRIP);
    tables.one(ana, renames(S1, 1, { name: 'Zoe', hh: 'x' }));
    tables.one(ana, undoes('seat', S1, 2, 8));
    expect(tables.seats.get(G)?.[1]).toMatchObject({ name: 'P0', household: null, rev: 3 });
    matchLog(tables);
  });

  it('is not what a rename needs that landed before somebody claimed the name', () => {
    const tables = startedGroup();
    const rename = renames(S1, 1, { name: 'Zoe' });
    tables.send(ana, [rename, renames(S1, 2, { hh: 'x' })]);
    tables.changeSeat(S1, { account_id: uuid(7, 0xc) });
    expect(refused(tables, rename)).toMatchObject({
      ...{ status: 409, code: 'conflict' },
      since: [{ op_id: rename.id }, { rev: 3 }],
    });
    // Nobody else renames them, on whatever revision.
    for (const b of [1, 3])
      expect(refused(tables, renames(S1, b, { name: 'Zed' }))).toMatchObject({ status: 403 });
  });

  it('never brings back the old name of somebody who has claimed it since', () => {
    const tables = startedGroup();
    tables.one(ana, renames(S1, 1, { name: 'Zoe' }));
    // Somebody claims the name; the op keeps the rename as the last one a phone can undo.
    tables.changeSeat(S1, { account_id: uuid(7, 0xc) });
    const head = tables.at(G, 6);
    head.state = { ...head.state, acct: uuid(7, 0xc) };
    const undo = undoes('seat', S1, 2, 6);
    expect(refused(tables, undo, guest())).toEqual({ id: undo.id, status: 403, code: 'forbidden' });
    // The household of such a name goes back, and the claim stays.
    tables.one(ana, renames(S1, 2, { hh: 'x' }));
    expect(tables.one(guest(), undoes('seat', S1, 3, 7))).toMatchObject({ status: 200 });
    expect(tables.logOf(G).at(-1)?.state).toEqual({
      name: 'Zoe',
      acct: uuid(7, 0xc),
      st: 'active',
    });
  });
});

describe('a version that is restored', () => {
  it('is a new revision with the state of the old one', () => {
    const tables = billed();
    tables.one(ana, puts(E, 1, costing(600)));
    tables.one(ana, puts(E, 2, costing(400)));
    const { results, writes } = tables.send(guest(), [restores('expense', E, 3, 6)]);
    expect(results).toMatchObject([{ status: 200, seq: 9, rev: 4 }]);
    expect(writes.ops).toMatchObject([{ kind: 'version.restore', undoes_seq: 6, prev_seq: 8 }]);
    expect(writes.ops[0]?.patch).toBeNull();
    expect(JSON.parse(writes.ops[0]?.state ?? '')).toEqual(tables.at(G, 6).state);
    expect(tables.balances()).toEqual(owing(1_000));
    matchLog(tables);
    // A deleted bill comes back the same way.
    tables.one(ana, op('expense.delete', { e: E, b: 4 }));
    expect(tables.one(ana, restores('expense', E, 5, 7))).toMatchObject({ status: 200, rev: 6 });
    expect(tables.balances()).toEqual(owing(600));
    matchLog(tables);
  });

  it('must be one of the same thing, and one in which it was there', () => {
    const tables = billed();
    tables.one(ana, puts(F, 0, bill(F, [S1])));
    tables.one(ana, op('expense.delete', { e: E, b: 1 }));
    for (const u of [7, 8, 99, 4])
      expect(refused(tables, restores('expense', E, 2, u)), String(u)).toMatchObject({
        status: 422,
        reason: 'target_missing',
      });
    expect(refused(tables, restores('seat', S1, 1, 5))).toMatchObject({ reason: 'target_missing' });
    expect(refused(tables, restores('expense', E, 1, 6))).toMatchObject({ status: 409 });
  });

  it('must change something', () => {
    const tables = billed();
    tables.one(ana, op('group.set', { b: 1, p: { simp: 1 } }));
    tables.one(ana, op('group.set', { b: 2, p: { simp: 0 } }));
    for (const same of [
      restores('expense', E, 1, 6),
      restores('group', G, 3, 1),
      restores('seat', S1, 1, 4),
    ])
      expect(refused(tables, same)).toMatchObject({
        status: 422,
        code: 'rejected',
        reason: 'invalid',
      });
    expect(tables.one(ana, restores('group', G, 3, 7))).toMatchObject({ status: 200, rev: 4 });
  });

  it('of the settings never deletes the group or says why it was put away', () => {
    const tables = startedGroup();
    tables.one(ana, op('group.set', { b: 1, p: { name: 'Lake' } }));
    tables.one(ana, op('group.delete', { b: 2 }));
    tables.one(ana, op('group.restore', { b: 3 }));
    tables.one(ana, op('group.set', { b: 4, p: { name: 'Sea' } }));
    Object.assign(tables.at(G, 7).state, { why: 'dormant' });
    expect(tables.one(ana, restores('group', G, 5, 7))).toMatchObject({ status: 200 });
    expect(tables.logOf(G).at(-1)?.state).toEqual({ ...TRIP, name: 'Lake' });
    expect(tables.groups.get(G)).toMatchObject({ name: 'Lake', deleted_at: null });
  });

  it('of a claimed name keeps the claim and the name', () => {
    const tables = startedGroup();
    // Before she claimed it, the creator's name was as it is: nothing is left to restore.
    expect(refused(tables, restores('seat', S0, 2, 2), guest())).toMatchObject({
      status: 422,
      code: 'rejected',
      reason: 'invalid',
    });
    tables.at(G, 2).state = { name: 'Anna', st: 'active' };
    const back = restores('seat', S0, 2, 2);
    expect(refused(tables, back, guest())).toEqual({ id: back.id, status: 403, code: 'forbidden' });
    tables.one(guest(), renames(S0, 2, { hh: 'x' }));
    tables.one(guest(), restores('seat', S0, 3, 3));
    expect(tables.logOf(G).at(-1)?.state).toEqual({
      name: 'Ana',
      acct: ana.account,
      st: 'active',
    });
    expect(tables.seats.get(G)?.[0]).toMatchObject({ account_id: ana.account, household: null });
    // Of what the name was before the claim only the household comes back.
    tables.at(G, 2).state = { name: 'Ana', hh: 'home', st: 'active' };
    expect(tables.one(guest(), restores('seat', S0, 4, 2))).toMatchObject({ status: 200, rev: 5 });
    expect(tables.logOf(G).at(-1)?.state).toEqual({
      name: 'Ana',
      hh: 'home',
      acct: ana.account,
      st: 'active',
    });
  });

  it('is never one of a bill that carries the id of the group', () => {
    const tables = startedGroup();
    tables.one(ana, puts(G, 0, bill(G, [S0, S1])));
    expect(refused(tables, restores('group', G, 1, 6))).toMatchObject({
      status: 422,
      reason: 'target_missing',
    });
    expect(refused(tables, restores('expense', G, 1, 1))).toMatchObject({
      status: 422,
      reason: 'target_missing',
    });
  });
});

describe('the caps of a group', () => {
  /**
   * A removed name is all square through two bills. The second one is edited away from them, or not
   * yet; to go back would give them a balance again, though the state it goes back to does not name them.
   */
  function square(names: number): Tables {
    const tables = startedGroup();
    tables.one(ana, puts(E, 0, bill(E, [S1, S2])));
    tables.one(ana, puts(F, 0, bill(F, [S0, S1])));
    tables.one(ana, puts(F, 1, bill(F, [S1, S2], { pay: [{ s: S2, a: 1_000 }] })));
    tables.changeSeat(S2, { status: 'removed' });
    const seats = tables.seats.get(G) ?? [];
    const more = Array.from({ length: names - 2 }, (_, i) => ({
      ...(seats[1] as (typeof seats)[number]),
      id: seatNo(100 + i),
    }));
    tables.seats.set(G, [...seats, ...more]);
    return tables;
  }

  it.each([
    ['an undo', () => undoes('expense', F, 2, 8)],
    ['a restore', () => restores('expense', F, 2, 7)],
  ])('hold for %s: at 200 names it changes nothing, and at 199 it lands', (_name, back) => {
    expect(refused(square(200), back())).toMatchObject({
      status: 422,
      code: 'rejected',
      reason: 'seat_cap',
    });
    const tables = square(199);
    expect(tables.one(ana, back())).toMatchObject({ status: 200 });
    expect(tables.balances()['USD']?.[S2]).toBe(-500);
    matchLog(tables);
  });

  it('hold for a restore that would bring back one currency too many', () => {
    const tables = billed();
    const caps = { currencies: 2 };
    const inYen = (e: string, cur: string): object => bill(e, [S0, S1], { cur });
    tables.one(ana, puts(E, 1, inYen(E, 'JPY')));
    tables.one(ana, puts(F, 0, inYen(F, 'EUR')));
    tables.one(ana, puts(C, 0, inYen(C, 'JPY')));
    const back = restores('expense', E, 2, 6);
    expect(reasonOf(refused(tables, back, ana, { caps }))).toBe('currency_cap');
    tables.one(ana, op('expense.delete', { e: F, b: 1 }));
    expect(tables.one(ana, back, { caps })).toMatchObject({ status: 200 });
    matchLog(tables);
  });
});

describe('on the ledger', () => {
  const rng = seededRng(14);
  const clock = testClock(TEST_EPOCH);
  const newId = (): string => newEntityId(clock, rng);

  it('each kind of thing goes back, with what it needs read for it', async () => {
    const [g, e, c, owner] = [newId(), newId(), newId(), await person()];
    const helper = await visitor();
    await apply(owner, [{ ...creates(g), id: newId() }, adds(S1, 'Bo', { g })]);
    await makeGrant(helper.device, g, S1);
    const one = async (change: PhoneOp): Promise<OpResult> =>
      (await apply(helper, [{ ...change, g }])).results[0] as OpResult;
    const landed = async (change: PhoneOp, seq: number, rev: number): Promise<void> =>
      expect(await one(change)).toEqual({ id: change.id, status: 200, seq, rev });

    await landed(puts(e, 0, bill(e, [S0, S1])), 5, 1);
    await landed(comments(c, e), 6, 1);
    await landed(op('comment.delete', { e: c, b: 1 }), 7, 2);
    await landed(undoes('comment', c, 2, 7), 8, 3);
    await landed(op('comment.delete', { e: c, b: 3 }), 9, 4);
    await landed(restores('comment', c, 4, 6), 10, 5);
    await landed(renames(S1, 1, { name: 'Zoe' }), 11, 2);
    await landed(undoes('seat', S1, 2, 11), 12, 3);
    await landed(restores('seat', S1, 3, 11), 13, 4);
    await landed(op('group.set', { b: 1, p: { cur: 'JPY' } }), 14, 2);
    await landed(undoes('group', g, 2, 14), 15, 3);
    await landed(restores('group', g, 3, 14), 16, 4);
    await landed(undoes('expense', e, 1, 5), 17, 2);
    await landed(restores('expense', e, 2, 5), 18, 3);
    // A name that did not change since says so, with its current op.
    expect(await one(undoes('seat', S1, 4, 11))).toMatchObject({ status: 409, head: { seq: 13 } });
    checkRows(await stored(g));
  });

  it('the creator keeps the claim and the group when a guest restores the first name', async () => {
    const [g, owner] = [newId(), await person()];
    await apply(owner, [{ ...creates(g), id: newId() }, adds(S1, 'Bo', { g })]);
    const helper = await visitor(g, S1);
    const before = await dumpAll();
    const same = await apply(helper, [{ ...restores('seat', S0, 2, 2), g }]);
    expect(same.results).toMatchObject([{ status: 422, code: 'rejected', reason: 'invalid' }]);
    await env.LEDGER.prepare(
      `UPDATE ops SET state = '{"name":"Anna","st":"active"}' WHERE group_id = ?1 AND seq = 2`,
    )
      .bind(g)
      .run();
    const other = await apply(helper, [{ ...restores('seat', S0, 2, 2), g }]);
    expect(other.results).toMatchObject([{ status: 403, code: 'forbidden' }]);
    const { ops, ...rest } = await dumpAll();
    expect(rest).toEqual(omit(before, 'ops'));
    expect(ops).toHaveLength(before.ops.length);
    expect((await stored(g)).seats[0]).toMatchObject({ account_id: owner.account });
    expect(rowIn(await sync(owner), g)).toMatchObject({ seat: S0, via: 'account' });
  });
});
