import { redactOp, type OpResult, type RedactState } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import {
  ana,
  bo,
  G,
  guest,
  op,
  refused,
  renames,
  seatNo,
  startedGroup,
  TRIP,
  undoes,
  uuid,
} from '../helpers/plan';

const [S0, S1, S2] = [seatNo(0), seatNo(1), seatNo(2)] as const;

/** An op that changes some settings of the group. */
const sets = (b: number, p: object, fields: object = {}) => op('group.set', { b, p, ...fields });
/** The seqs of the ops a conflict brings. */
const sinceOf = (result: OpResult): number[] | null =>
  'since' in result ? result.since.map(({ seq }) => seq) : null;

describe('two changes on one revision', () => {
  it('both land when they are of different settings', () => {
    const tables = startedGroup();
    tables.one(ana, sets(1, { name: 'Lake' }));
    const second = sets(1, { cur: 'JPY' });
    const { results, writes } = tables.send(guest(), [second]);
    expect(results).toEqual([{ id: second.id, status: 200, seq: 7, rev: 3 }]);
    // The op holds everything as it is after it, and what it changed.
    expect(writes.ops).toMatchObject([
      { rev: 3, prev_seq: 6, patch: '{"cur":"JPY"}', actor_kind: 'guest', delta: null },
    ]);
    expect(JSON.parse(writes.ops[0]?.state ?? '')).toEqual({ ...TRIP, name: 'Lake', cur: 'JPY' });
    expect(tables.groups.get(G)).toMatchObject({ name: 'Lake', rev: 3, last_seq: 7 });
  });

  it('conflict when they are of the same one, or when one of them is', () => {
    const tables = startedGroup();
    tables.one(ana, sets(1, { name: 'Lake', simp: 1 }));
    tables.one(ana, sets(2, { t: 'home' }));
    const late = refused(tables, sets(1, { simp: 0 }), guest());
    expect(late).toMatchObject({ status: 409, code: 'conflict', head: { seq: 7 } });
    expect(sinceOf(late)).toEqual([6, 7]);
    // On a later revision nobody touched it.
    expect(tables.one(guest(), sets(2, { simp: 0 }))).toMatchObject({ status: 200, rev: 4 });
    expect(refused(tables, sets(9, { t: 'trip' }))).toMatchObject({ status: 409, since: [] });
  });

  it('conflict after an undo, a restore or a deletion, which touch everything', () => {
    const tables = startedGroup();
    tables.one(ana, sets(1, { name: 'Lake' }));
    tables.one(ana, undoes('group', G, 2, 6));
    expect(sinceOf(refused(tables, sets(2, { t: 'home' })))).toEqual([7]);
    tables.one(ana, op('group.delete', { b: 3 }));
    tables.one(ana, op('group.restore', { b: 4 }));
    expect(sinceOf(refused(tables, sets(3, { t: 'home' })))).toEqual([8, 9]);
  });

  it('conflict when one was redacted, for the key it lost still says what it touched', () => {
    const tables = startedGroup();
    tables.one(ana, renames(S1, 1, { hh: 'The Lees' }));
    const redaction: RedactState = { e: S1, ek: 'seat', seqs: [6], unset: ['hh'] };
    const log = tables.logOf(G).map((each) => redactOp(each, redaction));
    expect(log[5]?.patch).toEqual({ hh: null });
    tables.ops.set(G, log);
    expect(sinceOf(refused(tables, renames(S1, 1, { hh: 'Lee' })))).toEqual([6]);
    expect(tables.one(ana, renames(S1, 1, { name: 'Zoe' }))).toMatchObject({ status: 200, rev: 3 });
  });

  it('are never merged over a hole in what happened', () => {
    const tables = startedGroup();
    for (let b = 1; b <= 4; b += 1) tables.one(ana, sets(b, { t: b % 2 ? 'home' : 'trip' }));
    const cut = new Map([[`${G}/${G}`, tables.logOf(G).slice(-2)]]);
    const input = (whole: object): never => ({ ...whole, chains: cut }) as never;
    const late = refused(tables, sets(1, { name: 'Lake' }), ana, { input });
    expect(late).toMatchObject({ status: 409, code: 'conflict', more: 1 });
    expect(sinceOf(late)).toEqual([8, 9]);
    // The same when the hole is between the ops next to the base and the current one.
    const log = tables.logOf(G).filter(({ entity_kind }) => entity_kind === 'group');
    const apart = new Map([[`${G}/${G}`, [log[1], log[4]]]]);
    const gap = (whole: object): never => ({ ...whole, chains: apart }) as never;
    const other = refused(tables, sets(1, { name: 'Lake' }), ana, { input: gap });
    expect(other).toMatchObject({ status: 409, code: 'conflict', more: 1 });
    expect(sinceOf(other)).toEqual([6]);
    expect(tables.one(ana, sets(1, { name: 'Lake' }))).toMatchObject({ status: 200, rev: 6 });
  });

  it('are one when the same op comes again, also after it was merged', () => {
    const tables = startedGroup();
    tables.one(ana, sets(1, { name: 'Lake' }));
    const second = sets(1, { t: 'home' });
    const first = tables.one(ana, second);
    expect(refused(tables, second)).toEqual({ ...first, replay: 1 });
  });

  it('are one also when the same op comes again with its keys in another order', () => {
    const tables = startedGroup();
    const split = (w: object): object => ({ m: 'shares', w });
    const sent = sets(1, { name: 'Lake', defSplit: split({ [S0]: 1, [S1]: 2 }) });
    const first = tables.one(ana, sent);
    const again = { ...sent, p: { defSplit: split({ [S1]: 2, [S0]: 1 }), name: 'Lake' } };
    expect(refused(tables, again)).toEqual({ ...first, replay: 1 });
  });
});

describe('a change', () => {
  it.each<[string, object, string, string]>([
    ['nothing', {}, 'p', 'empty'],
    ['an unknown setting', { name: 'Lake', del: 1 }, 'p', 'unknown_key'],
    ['the reason of a deletion', { why: 'dormant' }, 'p', 'unknown_key'],
    ['no value for one that must be there', { simp: null }, 'simp', 'invalid'],
    ['a value that is none', { cur: 'XXQ' }, 'cur', 'currency'],
    [
      'a split of 1 basis point',
      { defSplit: { m: 'percent', w: { [S1]: 1 } } },
      'defSplit',
      'invalid',
    ],
  ])('to %s is refused', (_name, p, path, code) => {
    expect(refused(startedGroup(), sets(1, p))).toMatchObject({
      status: 422,
      code: 'rejected',
      reason: 'invalid',
      issues: [{ path, code }],
    });
  });

  it('of a name cannot reach its account, its status or what it was merged into', () => {
    for (const key of ['acct', 'st', 'into', '__proto__']) {
      const p = JSON.parse(`{"${key}":"removed"}`) as object;
      expect(refused(startedGroup(), renames(S1, 1, p)), key).toMatchObject({
        reason: 'invalid',
        issues: [{ path: 'p', code: 'unknown_key' }],
      });
    }
  });

  it('removes a setting by null and keeps in the op that it did', () => {
    const tables = startedGroup();
    tables.one(ana, renames(S1, 1, { hh: 'The Lees' }));
    const { writes } = tables.send(ana, [renames(S1, 2, { hh: null })]);
    expect(writes.ops).toMatchObject([{ patch: '{"hh":null}' }]);
    expect(JSON.parse(writes.ops[0]?.state ?? '')).toEqual({ name: 'P0', st: 'active' });
    expect(writes.seatUpdates).toMatchObject([{ id: S1, household: null, rev: 3 }]);
    expect(writes.seatRevs).toEqual([{ g: G, e: S1, r: 2 }]);
  });

  it('is stored as it is normalized, in the state and in the patch', () => {
    const tables = startedGroup();
    const { writes } = tables.send(ana, [renames(S1, 1, { name: '  Zoe\u{308}   Lee ' })]);
    expect(JSON.parse(writes.ops[0]?.patch ?? '')).toEqual({ name: 'Zo\u{EB} Lee' });
    expect(JSON.parse(writes.ops[0]?.state ?? '')).toMatchObject({ name: 'Zo\u{EB} Lee' });
    expect(writes.seatUpdates).toMatchObject([{ name: 'Zo\u{EB} Lee' }]);
    expect(refused(tables, renames(S1, 2, { name: ' ' }))).toMatchObject({
      status: 422,
      code: 'name_invalid',
    });
  });

  it('names active people only, and leaves a split alone that it does not touch', () => {
    const tables = startedGroup();
    const split = { defSplit: { m: 'equal', w: { [S1]: 1, [S2]: 1 } } };
    tables.one(ana, sets(1, split));
    tables.changeSeat(S2, { status: 'removed' });
    expect(
      refused(tables, sets(2, { ...split, defSplit: { m: 'equal', w: { [S2]: 1 } } })),
    ).toMatchObject({ reason: 'seat_inactive', seat: S2 });
    const stranger = { defSplit: { m: 'equal', w: { [seatNo(9)]: 1 } } };
    expect(refused(tables, sets(2, stranger))).toMatchObject({ reason: 'seat_unknown' });
    expect(tables.one(ana, sets(2, { t: 'home' })).status).toBe(200);
    for (const key of ['av', 'cov'])
      expect(refused(tables, sets(3, { [key]: uuid(9) }))).toMatchObject({
        reason: 'file_not_ready',
      });
  });
});

describe('the name of somebody with an account', () => {
  it('is theirs alone: no member changes it, whatever else is wrong with the change', () => {
    const tables = startedGroup();
    tables.changeSeat(S2, { account_id: bo.account as string });
    const answer = { status: 403, code: 'forbidden' };
    for (const caller of [guest(), bo, ana])
      for (const change of [{ name: 'Anna' }, { name: 'Anna', hh: 'x' }, { name: 'Anna', st: 1 }])
        for (const fields of [{}, { ep: 7 }, { b: 9 }]) {
          const rename = renames(S0, 2, change, fields);
          expect(refused(tables, rename, caller)).toEqual({ id: rename.id, ...answer });
        }
  });

  it('leaves the household, and the names of everybody else, to any member', () => {
    const tables = startedGroup();
    expect(tables.one(guest(), renames(S0, 2, { hh: 'The Lees' }))).toMatchObject({ status: 200 });
    expect(tables.seats.get(G)?.[0]).toMatchObject({
      household: 'The Lees',
      account_id: ana.account,
    });
    expect(tables.logOf(G).at(-1)?.state).toEqual({
      name: 'Ana',
      hh: 'The Lees',
      acct: ana.account,
      st: 'active',
    });
    expect(tables.one(guest(), renames(S2, 1, { name: 'Cyd' }))).toMatchObject({ status: 200 });
  });
});
