import { utf8Length, type OpResult, type PhoneOp } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { omit } from '../../src/write/omit';
import {
  ana,
  bill,
  comments,
  G,
  guest,
  op,
  opId,
  puts,
  renames,
  refused,
  seatNo,
  startedGroup,
  type Tables,
  undoes,
  uuid,
} from '../helpers/plan';

const E = uuid(1);
const C = uuid(2);
const [S0, S1] = [seatNo(0), seatNo(1)] as const;

/** A group with a bill at revision 1, seq 6, and a comment on it, seq 7. */
function billed(): Tables {
  const tables = startedGroup();
  tables.send(ana, [puts(E, 0, bill(E, [S0, S1])), comments(C, E)]);
  return tables;
}

/** The bill with another total. */
const costing = (tot: number): object => bill(E, [S0, S1], { tot });

/** What the seqs and op ids of a conflict are. */
function conflictOf(result: OpResult): {
  head: number | undefined;
  since: number[];
  more: boolean;
} {
  if (!('since' in result)) throw new Error(`no conflict but ${JSON.stringify(result)}`);
  return {
    head: result.head?.seq,
    since: result.since.map(({ seq }) => seq),
    more: result.more === 1,
  };
}

describe('an edit of a bill', () => {
  it('on the current revision adds a revision that points to the one before', () => {
    const tables = billed();
    const edit = puts(E, 1, costing(600));
    const { results, writes } = tables.send(guest(), [edit]);
    expect(results).toEqual([{ id: edit.id, status: 200, seq: 8, rev: 2 }]);
    expect(writes.revs).toEqual([{ g: G, e: E, r: 1 }]);
    expect(writes.heads).toEqual([{ g: G, h: 7, del: 0 }]);
    expect(writes.ops).toMatchObject([
      {
        rev: 2,
        prev_seq: 6,
        undoes_seq: null,
        actor_kind: 'guest',
        actor_seat_id: S1,
        delta: JSON.stringify({ USD: { [S0]: -200, [S1]: 200 } }),
      },
    ]);
    expect(writes.entityInserts).toEqual([]);
    expect(writes.entityUpdates).toMatchObject([
      { id: E, rev: 2, last_seq: 8, last_op_id: edit.id, created_seq: 6, deleted: 0 },
    ]);
    expect(tables.balances()).toEqual({ USD: { [S0]: 300, [S1]: -300 } });
  });

  it('moves its money to another currency and leaves no zero behind', () => {
    const tables = billed();
    tables.one(ana, puts(E, 1, bill(E, [S0, S1], { cur: 'JPY' })));
    expect(tables.balances()).toEqual({ JPY: { [S0]: 500, [S1]: -500 } });
  });

  it('one revision behind brings the current op and the ops since, and writes nothing', () => {
    const tables = billed();
    tables.one(ana, puts(E, 1, costing(600)));
    const late = refused(tables, puts(E, 1, costing(700)), guest());
    expect(late).toMatchObject({ status: 409, code: 'conflict' });
    expect(conflictOf(late)).toEqual({ head: 8, since: [8], more: false });
    expect('head' in late && late.head).toEqual(tables.logOf(G)[7]);
  });

  it('ahead of the current revision is a conflict with nothing since', () => {
    const late = refused(billed(), puts(E, 5, costing(700)));
    expect(conflictOf(late)).toEqual({ head: 6, since: [], more: false });
  });

  it('far behind brings the 100 ops next to its base and says that there are more', () => {
    const tables = billed();
    for (let b = 1; b <= 120; b += 1) tables.one(ana, puts(E, b, costing(600 + b)));
    const late = conflictOf(refused(tables, puts(E, 1, costing(5))));
    expect(late.head).toBe(127);
    expect(late.since).toHaveLength(100);
    expect([late.since[0], late.since.at(-1), late.more]).toEqual([8, 107, true]);
    const exact = conflictOf(refused(tables, puts(E, 21, costing(5))));
    expect([exact.since.length, exact.since[0], exact.more]).toEqual([100, 28, false]);
  });

  it('whose chain was cut says that there are more, however few came', () => {
    const tables = billed();
    for (let b = 1; b <= 4; b += 1) tables.one(ana, puts(E, b, costing(600 + b)));
    const input = (whole: object): never => {
      const chains = new Map([[`${G}/${E}`, tables.logOf(G).slice(-2)]]);
      return { ...whole, chains } as never;
    };
    const late = refused(tables, puts(E, 1, costing(5)), ana, { input });
    expect(conflictOf(late)).toEqual({ head: 11, since: [10, 11], more: true });
    // When its bytes were cut, the current op stands apart from those next to the base.
    const apart = (whole: object): never => {
      const log = tables.logOf(G);
      const chains = new Map([[`${G}/${E}`, [log[7], log[8], log[10]]]]);
      return { ...whole, chains } as never;
    };
    const gap = refused(tables, puts(E, 1, costing(5)), ana, { input: apart });
    expect(conflictOf(gap)).toEqual({ head: 11, since: [8, 9], more: true });
  });

  it('that was applied and then superseded finds its own op in the answer', () => {
    const tables = billed();
    const mine = puts(E, 1, costing(600));
    tables.one(guest(), mine);
    // Sent again while it is the current one, it is a replay.
    expect(refused(tables, mine, guest())).toEqual({
      id: mine.id,
      status: 200,
      seq: 8,
      rev: 2,
      replay: 1,
    });
    tables.one(ana, puts(E, 2, costing(700)));
    const again = refused(tables, mine, guest());
    expect(conflictOf(again)).toEqual({ head: 9, since: [8, 9], more: false });
    expect('since' in again && again.since[0]?.op_id).toBe(mine.id);
  });

  it('finds its own op also after 120 others, and when the bytes cut what there is to show', () => {
    const tables = billed();
    const mine = puts(E, 1, costing(600));
    tables.one(guest(), mine);
    for (let b = 2; b <= 121; b += 1) tables.one(ana, puts(E, b, costing(600 + b)));
    const again = refused(tables, mine, guest());
    expect(conflictOf(again)).toMatchObject({ head: 128, more: true });
    expect('since' in again && [again.since.length, again.since[0]?.op_id]).toEqual([100, mine.id]);
    const size = (seq: number): number => utf8Length(JSON.stringify(tables.at(G, seq)));
    // Room for the current op and three more.
    const caps = { conflictBytes: size(128) + size(8) + size(9) + size(10) };
    const cut = refused(tables, mine, guest(), { caps });
    expect(conflictOf(cut)).toEqual({ head: 128, since: [8, 9, 10], more: true });
    expect('since' in cut && cut.since[0]?.op_id).toBe(mine.id);
  });

  it('cannot reach a deleted bill, nor can a second delete', () => {
    const tables = billed();
    const gone = op('expense.delete', { e: E, b: 1 });
    const { writes } = tables.send(ana, [gone]);
    expect(writes.ops).toMatchObject([{ state: '{"del":1}', rev: 2, prev_seq: 6 }]);
    // The effect stays, so that the bill can come back.
    expect(writes.entityUpdates).toMatchObject([
      { deleted: 1, effect: JSON.stringify({ USD: { [S0]: 500, [S1]: -500 } }) },
    ]);
    expect(tables.balances()).toEqual({});
    const missing = { status: 422, code: 'rejected', reason: 'target_missing' };
    expect(refused(tables, puts(E, 2, costing(5)))).toMatchObject(missing);
    expect(refused(tables, op('expense.delete', { e: E, b: 2 }))).toMatchObject(missing);
    expect(conflictOf(refused(tables, puts(E, 1, costing(5))))).toMatchObject({ since: [8] });
  });

  it('is checked like a new bill, and a comment that is deleted keeps its bill', () => {
    const tables = billed();
    expect(refused(tables, puts(E, 1, bill(E, [S0, seatNo(9)])))).toMatchObject({
      reason: 'seat_unknown',
    });
    expect(refused(tables, puts(E, 1, { ...costing(5), files: [uuid(9)] }))).toMatchObject({
      reason: 'file_not_ready',
    });
    const { writes } = tables.send(ana, [op('comment.delete', { e: C, b: 1 })]);
    expect(writes.entityUpdates).toMatchObject([{ id: C, deleted: 1, parent_id: E }]);
  });
});

describe('an edit of the wrong kind', () => {
  it('finds no target and writes nothing', () => {
    const tables = billed();
    const ops = [
      op('comment.delete', { e: E, b: 1 }),
      puts(C, 1, bill(C, [S1])),
      op('expense.delete', { e: C, b: 1 }),
      op('undo', { ek: 'comment', e: E, b: 1, u: 6 }),
      op('undo', { ek: 'group', e: E, b: 1, u: 6 }),
      op('version.restore', { ek: 'seat', e: seatNo(9), b: 1, u: 4 }),
      op('expense.delete', { e: uuid(8), b: 1 }),
      op('seat.set', { e: seatNo(9), b: 1, p: { name: 'Eve' } }),
    ];
    for (const phoneOp of ops)
      expect(refused(tables, phoneOp), phoneOp.k).toMatchObject({
        status: 422,
        code: 'rejected',
        reason: 'target_missing',
      });
  });

  it('is no replay when it carries the id of the op that is there', () => {
    const tables = billed();
    const id = tables.at(G, 7).op_id;
    const taken = { status: 422, reason: 'id_taken' };
    // The comment was made with this id: deleting it, or undoing it, under the same id did not happen.
    for (const phoneOp of [
      op('comment.delete', { e: C, b: 1, id }),
      op('undo', { ek: 'comment', e: C, b: 1, u: 7, id }),
    ])
      expect(refused(tables, phoneOp)).toMatchObject(taken);
    const edit = puts(E, 1, costing(600));
    tables.one(ana, edit);
    expect(refused(tables, { ...edit, b: 2 } as PhoneOp)).toMatchObject(taken);
    // On the same revision, only the kind tells that this was never done.
    const deletion = op('expense.delete', { e: E, b: 1, id: edit.id });
    expect(refused(tables, deletion)).toMatchObject(taken);
    // Of a patch its fields and their values count, in whatever form they are sent.
    const rename = renames(S1, 1, { name: 'Zoe', hh: 'x' });
    tables.one(ana, rename);
    const again = { ...rename, p: { hh: 'x ', name: ' Zoe' } } as PhoneOp;
    expect(refused(tables, again)).toMatchObject({ status: 200, replay: 1 });
    for (const p of [{ name: 'Zed', hh: 'x' }, { name: 'Zoe' }, { name: 'Zoe', hh: null }, {}])
      expect(refused(tables, { ...rename, p } as PhoneOp)).toMatchObject(taken);
  });
});

describe('an edit under the id of an older op of the same thing', () => {
  const taken = { status: 422, code: 'rejected', reason: 'id_taken' };

  it('is refused, and never lands beside the changes of others', () => {
    const tables = billed();
    const [x, y] = [renames(S1, 1, { hh: 'a' }), renames(S1, 2, { hh: 'b' })];
    tables.send(ana, [x]);
    tables.send(ana, [y]);
    // With an id of its own it lands beside them, for it changes something else.
    const other = renames(S1, 1, { name: 'Zoe' });
    expect(refused(tables, { ...other, id: x.id } as PhoneOp)).toMatchObject(taken);
    // The very same one is told what happened since.
    expect(conflictOf(refused(tables, x))).toMatchObject({ since: [8, 9] });
    expect(tables.one(ana, other)).toMatchObject({ status: 200, rev: 4 });
  });

  it('is refused for every kind of change, and shown the ops since when it is that very op', () => {
    const tables = billed();
    const edit = puts(E, 1, costing(600));
    tables.one(ana, edit);
    const back = undoes('expense', E, 2, 8);
    tables.one(ana, back);
    tables.one(ana, puts(E, 3, costing(700)));
    expect(conflictOf(refused(tables, edit))).toMatchObject({ since: [8, 9, 10] });
    expect(conflictOf(refused(tables, back))).toMatchObject({ since: [9, 10] });
    for (const phoneOp of [
      op('expense.delete', { e: E, b: 1, id: edit.id }),
      op('undo', { ek: 'expense', e: E, b: 1, u: 6, id: edit.id }),
      op('version.restore', { ek: 'expense', e: E, b: 2, u: 6, id: back.id }),
      { ...edit, id: back.id } as PhoneOp,
      { ...back, u: 6 } as PhoneOp,
    ])
      expect(refused(tables, phoneOp)).toMatchObject(taken);
  });

  it('of the group is refused too', () => {
    const tables = billed();
    const set = op('group.set', { b: 1, p: { name: 'Cabin' } });
    tables.one(ana, set);
    tables.one(ana, op('group.set', { b: 2, p: { cur: 'EUR' } }));
    const other = op('group.set', { b: 1, p: { simp: 1 }, id: set.id });
    expect(refused(tables, other)).toMatchObject(taken);
    expect(conflictOf(refused(tables, set))).toMatchObject({ since: [8, 9] });
    const gone = op('group.delete', { b: 1, id: set.id });
    expect(refused(tables, gone)).toMatchObject(taken);
  });
});

/** An edit of each kind that has a base revision, on the revision that is current in billed(). */
const EDITS: [string, () => PhoneOp, number][] = [
  ['expense.put', () => puts(E, 1, costing(5)), 6],
  ['expense.delete', () => op('expense.delete', { e: E, b: 1 }), 6],
  ['comment.delete', () => op('comment.delete', { e: C, b: 1 }), 7],
  ['group.set', () => op('group.set', { b: 1, p: { name: 'Cabin' } }), 1],
  ['group.delete', () => op('group.delete', { b: 1 }), 1],
  ['group.restore', () => op('group.restore', { b: 1 }), 1],
  ['seat.set', () => op('seat.set', { e: S1, b: 1, p: { name: 'Eve' } }), 4],
  ['undo', () => op('undo', { ek: 'expense', e: E, b: 1, u: 6 }), 6],
  ['version.restore', () => op('version.restore', { ek: 'seat', e: S1, b: 1, u: 4 }), 4],
];

describe('an edit made before the group was restored', () => {
  it.each(EDITS)('is a conflict with the current op alone: %s', (_kind, edit, head) => {
    const tables = billed();
    tables.changeGroup({ epoch: 9 });
    for (const phoneOp of [edit(), omit(edit(), 'ep') as PhoneOp, { ...edit(), ep: 10 }]) {
      const answer = refused(tables, phoneOp);
      expect(answer).toMatchObject({ status: 409, code: 'conflict' });
      expect(conflictOf(answer)).toEqual({ head, since: [], more: false });
    }
    // Also when it is behind, where a patch could merge.
    const behind = { ...edit(), b: 0 } as PhoneOp;
    if (_kind !== 'expense.put')
      expect(conflictOf(refused(tables, behind))).toEqual({ head, since: [], more: false });
  });

  it.each(EDITS)('is still a replay while it is the current op: %s', (kind, edit) => {
    const tables = billed();
    tables.changeGroup({ epoch: 9 });
    const phoneOp = edit();
    const e = 'e' in phoneOp ? phoneOp.e : G;
    const [current] = tables
      .logOf(G)
      .filter((each) => each.entity_id === e)
      .slice(-1);
    // What the log holds once the op has been applied.
    const undoes_seq = 'u' in phoneOp ? phoneOp.u : null;
    const patch = 'p' in phoneOp ? phoneOp.p : null;
    const state = { ...current?.state, ...patch };
    const landed = { op_id: phoneOp.id, kind, rev: 2, seq: 8, undoes_seq, patch, state };
    const applied = { ...current, ...landed };
    const input = (whole: object): never => {
      const { entities } = tables;
      const old = entities.get(`${G}/${e}`);
      const head = { rev: 2, lastSeq: 8, lastOpId: phoneOp.id, head: applied };
      return {
        ...whole,
        entities: old ? new Map(entities).set(`${G}/${e}`, { ...old, ...head } as never) : entities,
        groupOps: new Map([[G, e === G ? applied : tables.logOf(G)[0]]]),
        seats: new Map([
          [
            G,
            (tables.seats.get(G) ?? []).map((seat) =>
              seat.id === e ? { ...seat, rev: 2, last_seq: 8 } : seat,
            ),
          ],
        ]),
        targets: new Map([[`${G}/8`, applied]]),
        chains: new Map(),
      } as never;
    };
    if (e === G) tables.changeGroup({ rev: 2, last_seq: 8 });
    expect(refused(tables, phoneOp, ana, { input })).toEqual({
      id: phoneOp.id,
      status: 200,
      seq: 8,
      rev: 2,
      replay: 1,
    });
  });

  it('waits for the next day like any other when the day is over', () => {
    const tables = startedGroup();
    const late = renames(seatNo(1), 1, { name: 'Zoe' }, { ep: 9 });
    expect(refused(tables, late)).toMatchObject({ status: 409, code: 'conflict' });
    expect(refused(tables, late, ana, { opsToday: 1_000 })).toMatchObject({
      status: 429,
      code: 'daily_cap',
    });
  });

  it('does not hold back what is new', () => {
    const tables = billed();
    tables.changeGroup({ epoch: 9 });
    const [E2, C2] = [uuid(5), uuid(6)];
    const { results } = tables.send(ana, [puts(E2, 0, bill(E2, [S1])), comments(C2, E)]);
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect(opId()).not.toBe(opId());
  });
});

describe('the conflicts of one answer', () => {
  const bills = [1, 2, 3].map((n) => uuid(n, 5));
  /** Three bills of three revisions each; the first has the seqs 6, 9 and 12. */
  function changed(): Tables {
    const tables = startedGroup();
    for (const b of [0, 1, 2])
      tables.send(
        ana,
        bills.map((e) => puts(e, b, bill(e, [S0, S1], { tot: 600 + b }))),
      );
    return tables;
  }
  const late = bills.map((e) => puts(e, 1, bill(e, [S0], { tot: 5 })));
  /** The bytes of an op as the answer has it. */
  const sizeOf = (tables: Tables, seq: number): number =>
    utf8Length(JSON.stringify(tables.at(G, seq)));

  it('share one number of bytes: the ops next to the base stay, then the current one, then none', () => {
    const tables = changed();
    const send = (conflictBytes: number): OpResult[] =>
      tables.send(ana, late, { caps: { conflictBytes } }).results;
    // Each current op comes twice, by itself and as the last of those since.
    const [a, b, c] = [0, 1, 2].map((n) => 2 * sizeOf(tables, 12 + n) + sizeOf(tables, 9 + n)) as [
      number,
      number,
      number,
    ];
    expect(send(a + b + c).map(conflictOf)).toEqual([
      { head: 12, since: [9, 12], more: false },
      { head: 13, since: [10, 13], more: false },
      { head: 14, since: [11, 14], more: false },
    ]);
    expect(send(a + b + c - 1).map(conflictOf)[2]).toEqual({ head: 14, since: [11], more: true });
    const [one, two, three] = send(a + sizeOf(tables, 13));
    expect([one, two].map((each) => conflictOf(each as OpResult))).toEqual([
      { head: 12, since: [9, 12], more: false },
      { head: 13, since: [], more: true },
    ]);
    // Sent again, it may be the first of its request.
    expect(three).toEqual({ id: late[2]?.id, status: 409, code: 'busy' });
  });

  it('bring at least the current op of the first, whatever that weighs', () => {
    const { results } = changed().send(ana, late, { caps: { conflictBytes: 0 } });
    expect(conflictOf(results[0] as OpResult)).toEqual({ head: 12, since: [], more: true });
    expect(results.slice(1)).toMatchObject([{ code: 'busy' }, { code: 'busy' }]);
  });

  it('count one with nothing since as well', () => {
    const tables = changed();
    const old = late.map((each) => ({ ...each, ep: 7 }));
    const caps = { conflictBytes: sizeOf(tables, 12) };
    const { results } = tables.send(ana, old, { caps });
    expect(results.map(({ status }) => status)).toEqual([409, 409, 409]);
    expect(conflictOf(results[0] as OpResult)).toEqual({ head: 12, since: [], more: false });
    expect(results.slice(1)).toMatchObject([{ code: 'busy' }, { code: 'busy' }]);
  });
});
