import { GroupScript } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import type { ExpenseState } from '../../src/schemas/expense';
import type { OpRecord } from '../../src/schemas/op';
import type { PaymentState } from '../../src/schemas/states';
import {
  addUnits,
  deltaOf,
  expenseEffect,
  paymentEffect,
  type Effect,
} from '../../src/fold/effects';
import {
  applyOp,
  balancesOf,
  effectOf,
  emptyFold,
  foldOps,
  redactionsOf,
} from '../../src/fold/fold';
import {
  applyRedaction,
  isTombstone,
  isUndoable,
  TOMBSTONE,
  undoState,
} from '../../src/fold/history';

const [S1, S2, S3] = ['s000000001', 's000000002', 's000000003'] as const;
const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
const E1 = '0199f2a0-0000-7000-8000-000000000001';
const F1 = '0199f2a0-0000-7000-8000-0000000000f1';

const BILL: ExpenseState = {
  d: 'Dinner at the lake',
  date: '2026-10-15',
  cat: 'food.eating_out',
  cur: 'USD',
  exp: 2,
  tot: 1000,
  ref: 0,
  pay: [
    { s: S1, a: 600 },
    { s: S2, a: 400 },
  ],
  split: { m: 'equal', in: { seats: [S1, S2, S3] } },
  owed: { [S1]: 333, [S2]: 334, [S3]: 333 },
  eng: 1,
};

const PAYMENT: PaymentState = {
  from: S3,
  to: S1,
  a: 333,
  cur: 'USD',
  exp: 2,
  date: '2026-10-16',
  meth: 'cash',
  auto: 0,
  eng: 1,
};

/** A group with three seats and one bill of 10.00 over all three, paid by the first seat. */
function threeSeats(): GroupScript {
  const script = new GroupScript(GROUP);
  script.createGroup();
  script.addSeat(S1, 'Ana');
  script.addSeat(S2, 'Bo');
  script.addSeat(S3, 'Chloe');
  script.putBill(E1, {
    tot: 1000,
    split: { m: 'equal', in: { seats: [S1, S2, S3] } },
    pay: [{ s: S1, a: 1000 }],
  });
  return script;
}

describe('effects and deltas (spec 7.9)', () => {
  it('is what each seat paid minus what it owes, summing to zero', () => {
    expect(expenseEffect(BILL)).toEqual({ USD: { [S1]: 267, [S2]: 66, [S3]: -333 } });
  });

  it('negates a refund and takes a net row as written', () => {
    expect(expenseEffect({ ...BILL, ref: 1 })).toEqual({
      USD: { [S1]: -267, [S2]: -66, [S3]: 333 },
    });
    const net: ExpenseState = {
      ...BILL,
      tot: -1500,
      pay: [],
      owed: {},
      split: { m: 'net', in: { [S1]: 1500, [S2]: -1500 } },
    };
    expect(expenseEffect(net)).toEqual({ USD: { [S1]: 1500, [S2]: -1500 } });
  });

  it('gives a payment plus the amount for the payer and minus it for the receiver', () => {
    expect(paymentEffect(PAYMENT)).toEqual({ USD: { [S3]: 333, [S1]: -333 } });
  });

  it('drops zero entries and currencies left empty', () => {
    expect(
      expenseEffect({
        ...BILL,
        pay: [{ s: S1, a: 1000 }],
        split: { m: 'equal', in: { seats: [S1] } },
        owed: { [S1]: 1000 },
      }),
    ).toEqual({});
  });

  it('takes the delta as the new effect minus the old', () => {
    const before: Effect = { USD: { [S1]: 500, [S2]: -500 } };
    const after: Effect = { USD: { [S1]: 300, [S3]: -300 }, JPY: { [S2]: 7, [S3]: -7 } };
    expect(deltaOf(null, after)).toEqual(after);
    expect(deltaOf(before, null)).toEqual({ USD: { [S1]: -500, [S2]: 500 } });
    expect(deltaOf(before, after)).toEqual({
      USD: { [S1]: -200, [S2]: 500, [S3]: -300 },
      JPY: { [S2]: 7, [S3]: -7 },
    });
    expect(deltaOf(before, before)).toEqual({});
  });

  it('refuses a sum outside the safe integers', () => {
    const target: Effect = { USD: { [S1]: Number.MAX_SAFE_INTEGER } };
    expect(() => addUnits(target, 'USD', S1, 1)).toThrow('overflow');
  });
});

describe('tombstones, undo and redaction (spec 7.6, 7.10)', () => {
  it('knows the tombstone and nothing else', () => {
    expect([
      isTombstone(TOMBSTONE),
      isTombstone({ del: 1, name: 'x' }),
      isTombstone(null),
      isTombstone('del'),
    ]).toEqual([true, false, false, false]);
  });

  it('refuses to undo events, claims, unclaims and forgetting', () => {
    expect(
      ['expense.put', 'seat.set', 'undo', 'group.delete'].map((kind) =>
        isUndoable(kind as OpRecord['kind']),
      ),
    ).toEqual([true, true, true, true]);
    expect(
      ['seat.claim', 'seat.unclaim', 'seat.forget', 'redact', 'file.purge', 'link.reset'].some(
        (kind) => isUndoable(kind as OpRecord['kind']),
      ),
    ).toBe(false);
  });

  it('undoes a create with the tombstone and an edit with the state before it', () => {
    const script = threeSeats();
    const create = script.head(E1) as OpRecord;
    expect(undoState(create, null)).toEqual(TOMBSTONE);
    const edit = script.putBill(E1, {
      tot: 900,
      split: { m: 'equal', in: { seats: [S1, S2, S3] } },
      pay: [{ s: S1, a: 900 }],
    });
    expect(undoState(edit, create)).toEqual(create.state);
    // A few columns are enough, as the statement that reads ops by their seqs returns them.
    const { kind, entity_kind, entity_id, prev_seq } = edit;
    const { seq, entity_id: before, state } = create;
    expect(
      undoState({ kind, entity_kind, entity_id, prev_seq }, { seq, entity_id: before, state }),
    ).toEqual(create.state);
  });

  it('refuses an undo that breaks the contract', () => {
    const script = threeSeats();
    const group = script.ops[0] as OpRecord;
    const seat = script.ops[1] as OpRecord;
    const bill = script.head(E1) as OpRecord;
    const edit = script.putBill(E1, {
      tot: 900,
      split: { m: 'equal', in: { seats: [S1] } },
      pay: [{ s: S1, a: 900 }],
    });
    expect(() => undoState(group, null)).toThrow('not_undoable');
    expect(() => undoState(seat, null)).toThrow('not_undoable');
    expect(() => undoState(script.purgeFile(F1), null)).toThrow('not_undoable');
    expect(() => undoState(edit, null)).toThrow('undo_chain');
    expect(() => undoState(edit, { ...bill, seq: 99 })).toThrow('undo_chain');
    expect(() => undoState(edit, { ...seat, seq: bill.seq })).toThrow('undo_chain');
  });

  it('sets only the text fields a state has, and removes the listed keys', () => {
    const state = { name: 'Ana', st: 'active', acct: E1 };
    expect(
      applyRedaction(state, {
        e: S1,
        ek: 'seat',
        seqs: [2],
        set: { name: 'Former member', d: 'unused' },
        unset: ['acct'],
      }),
    ).toEqual({
      name: 'Former member',
      st: 'active',
    });
    expect(applyRedaction({ name: 'Ana', st: 'active' }, { e: S1, ek: 'seat', seqs: [2] })).toEqual(
      { name: 'Ana', st: 'active' },
    );
  });
});

describe('the fold (spec 7.11, T3)', () => {
  it('folds a group into seats, heads and balances', () => {
    const fold = foldOps(GROUP, threeSeats().ops);
    expect(fold.headSeq).toBe(5);
    expect(fold.seats.size).toBe(3);
    expect(fold.entities.get(E1)?.deleted).toBe(false);
    // 10.00 over three, paid by Ana: E1's rotation gives Bo the extra cent.
    expect(balancesOf(fold)).toEqual({ USD: { [S1]: 667, [S2]: -334, [S3]: -333 } });
  });

  it('changes nothing for an entity op whose seq is not above the last one applied', () => {
    const script = threeSeats();
    const fold = foldOps(GROUP, script.ops);
    const bill = script.head(E1) as OpRecord;
    expect(applyOp(fold, bill)).toEqual({});
    expect(applyOp(fold, script.ops[1] as OpRecord)).toEqual({});
    expect(balancesOf(fold)).toEqual({ USD: { [S1]: 667, [S2]: -334, [S3]: -333 } });
  });

  it('keeps the highest seq it has seen when an older page arrives late', () => {
    const script = threeSeats();
    const fold = foldOps(GROUP, script.ops.slice(3));
    for (const op of script.ops.slice(0, 3)) applyOp(fold, op);
    expect(fold.headSeq).toBe(5);
    expect(fold.seats.size).toBe(3);
  });

  it('removes a deleted bill from the balances, keeps its last live effect, and restores it on undo', () => {
    const script = threeSeats();
    script.deleteBill(E1);
    const deleted = foldOps(GROUP, script.ops);
    expect(balancesOf(deleted)).toEqual({});
    expect(deleted.entities.get(E1)).toMatchObject({
      deleted: true,
      effect: { USD: { [S1]: 667, [S2]: -334, [S3]: -333 } },
    });
    script.undoHead(E1);
    const restored = foldOps(GROUP, script.ops);
    expect(restored.entities.get(E1)?.deleted).toBe(false);
    expect(balancesOf(restored)).toEqual({ USD: { [S1]: 667, [S2]: -334, [S3]: -333 } });
  });

  it('moves the group head forward only, and marks a soft-deleted group', () => {
    const script = threeSeats();
    const fold = foldOps(GROUP, script.ops);
    const deleteOp: OpRecord = {
      ...(script.ops[0] as OpRecord),
      seq: 6,
      kind: 'group.delete',
      rev: 2,
      prev_seq: 1,
      state: { name: 'Lakeside cabin weekend', t: 'trip', cur: 'USD', simp: 0, del: 1 },
    };
    applyOp(fold, deleteOp);
    expect(fold.group).toMatchObject({ deleted: true, lastSeq: 6 });
    applyOp(fold, script.ops[0] as OpRecord);
    expect(fold.group?.lastSeq).toBe(6);
  });

  it('applies a redaction to the head only when its seq is listed, whatever came between', () => {
    const script = threeSeats();
    const unredacted = foldOps(GROUP, script.ops);
    const event = script.redact({ id: S1, kind: 'seat' }, { name: 'Former member' });
    applyOp(unredacted, event);
    expect(unredacted.seats.get(S1)?.state).toEqual({ name: 'Former member', st: 'active' });
    script.renameSeat(S2, 'Bea');
    const later = {
      ...event,
      seq: 8,
      state: { e: S2, ek: 'seat', seqs: [3], set: { name: 'Former member' } },
    };
    const fold = foldOps(GROUP, script.ops);
    applyOp(fold, later);
    expect(fold.seats.get(S2)?.state).toEqual({ name: 'Bea', st: 'active' });
    applyOp(fold, { ...later, state: { e: E1, ek: 'expense', seqs: [5], set: { d: '(erased)' } } });
    expect((fold.entities.get(E1)?.state as ExpenseState).d).toBe('(erased)');
    applyOp(fold, { ...later, state: { e: S1, ek: 'seat', seqs: [1] } });
    applyOp(fold, {
      ...later,
      state: {
        e: '0199f2a0-0000-7000-8000-0000000000ff',
        ek: 'comment',
        seqs: [1],
        set: { text: 'x' },
      },
    });
    expect(fold.seats.get(S1)?.state).toEqual({ name: 'Former member', st: 'active' });
  });

  it('rewrites a copy made before a redaction when it arrives after the redact event (F1)', () => {
    const script = new GroupScript(GROUP);
    script.createGroup();
    script.addSeat(S1, 'Priya');
    const before = JSON.parse(JSON.stringify(script.ops[1])) as OpRecord;
    const event = script.redact({ id: S1, kind: 'seat' }, { name: 'Former member' });
    const fold = foldOps(GROUP, [event, script.ops[0] as OpRecord, before]);
    expect(fold.seats.get(S1)?.state).toEqual({ name: 'Former member', st: 'active' });
    expect([...fold.redactions]).toEqual([[S1, [{ seq: 3, r: event.state }]]]);
    expect(redactionsOf(fold, before)).toEqual([event.state]);
    expect(redactionsOf(fold, { ...before, seq: 9 })).toEqual([]);
    expect(redactionsOf(fold, { ...before, entity_id: S2 })).toEqual([]);
    expect(redactionsOf(fold, { ...before, entity_kind: 'comment' })).toEqual([]);
    expect(foldOps(GROUP, [before, event, before]).seats.get(S1)?.state).toEqual({
      name: 'Former member',
      st: 'active',
    });
  });

  it('applies two redactions of one op oldest first, whatever order they arrive in', () => {
    const script = new GroupScript(GROUP);
    script.createGroup();
    script.addSeat(S1, 'Priya');
    const add = JSON.parse(JSON.stringify(script.ops[1])) as OpRecord;
    const first: OpRecord = {
      ...(script.ops[0] as OpRecord),
      seq: 3,
      kind: 'redact',
      entity_kind: 'event',
      rev: 0,
      state: { e: S1, ek: 'seat', seqs: [2], set: { name: 'Former member' } },
    };
    const second: OpRecord = {
      ...first,
      seq: 4,
      state: { e: S1, ek: 'seat', seqs: [2], set: { name: 'Someone' } },
    };
    const other: OpRecord = {
      ...first,
      seq: 5,
      state: { e: E1, ek: 'expense', seqs: [2], set: { d: '(erased)' } },
    };
    for (const order of [
      [add, first, second, other],
      [second, other, first, add],
      [second, add, first],
      [add, second, first],
    ]) {
      expect(foldOps(GROUP, order).seats.get(S1)?.state).toEqual({ name: 'Someone', st: 'active' });
    }
  });

  it('refuses an op newer than this engine and leaves the fold as it was', () => {
    const script = threeSeats();
    const fold = foldOps(GROUP, script.ops.slice(0, 4));
    const newer = { ...(script.ops[4] as OpRecord), schema_v: 2 };
    expect(() => applyOp(fold, newer)).toThrow('schema_too_new');
    expect([fold.headSeq, fold.entities.size, balancesOf(fold)]).toEqual([4, 0, {}]);
  });

  it('folds a balance past the safe integers and refuses only to read it (F4)', () => {
    const script = new GroupScript(GROUP);
    script.createGroup();
    const big = (n: number): string =>
      `0199f2a0-0000-7000-8000-00000000${n.toString(16).padStart(4, '0')}`;
    for (let n = 1; n <= 901; n += 1) {
      script.putBill(big(n), {
        tot: 10_000_000_000_000,
        split: { m: 'equal', in: { seats: [S2, S3] } },
        pay: [{ s: S1, a: 10_000_000_000_000 }],
      });
    }
    const fold = foldOps(GROUP, script.ops.slice(0, 901));
    const balances = balancesOf(fold);
    expect(balances).toEqual({
      USD: {
        [S1]: 9_000_000_000_000_000,
        [S2]: -4_500_000_000_000_000,
        [S3]: -4_500_000_000_000_000,
      },
    });
    expect(applyOp(fold, script.ops[901] as OpRecord)).toEqual(script.ops[901]?.delta);
    expect([fold.headSeq, fold.entities.size]).toEqual([902, 901]);
    expect(() => balancesOf(fold)).toThrow('overflow');
    applyOp(fold, script.deleteBill(big(901)));
    expect(balancesOf(fold)).toEqual(balances);
  });

  it('folds bills at the cap in seq order and in entity id order to the same balances', () => {
    const script = new GroupScript(GROUP);
    script.createGroup();
    const cap = 10_000_000_000_000;
    // Two seats pay for each other in turn, so the real balances never pass one bill. By entity id
    // every bill the first seat paid comes first, and 901 of them pass the safe integers.
    for (let n = 0; n < 1802; n += 1) {
      const [payer, other] = n % 2 === 0 ? [S1, S2] : [S2, S1];
      const id = `0199f2a0-0000-7000-8${n % 2}00-${n.toString(16).padStart(12, '0')}`;
      script.putBill(id, {
        tot: cap,
        split: { m: 'equal', in: { seats: [other] } },
        pay: [{ s: payer, a: cap }],
      });
    }
    script.putBill(E1, {
      tot: 700,
      split: { m: 'equal', in: { seats: [S2] } },
      pay: [{ s: S1, a: 700 }],
    });
    const byId = [...script.ops].sort((a, b) => (a.entity_id < b.entity_id ? -1 : 1));
    expect(byId).not.toEqual(script.ops);
    expect(901 * cap).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
    const balances = { USD: { [S1]: 700, [S2]: -700 } };
    expect(balancesOf(foldOps(GROUP, script.ops))).toEqual(balances);
    expect(balancesOf(foldOps(GROUP, byId))).toEqual(balances);
  });

  it('records purged files and ignores the other events', () => {
    const script = threeSeats();
    script.purgeFile(F1);
    const fold = foldOps(GROUP, script.ops);
    expect([...fold.purgedFiles]).toEqual([F1]);
    const join: OpRecord = {
      ...(script.ops[5] as OpRecord),
      seq: 7,
      kind: 'device.join',
      state: {},
    };
    expect(applyOp(fold, join)).toEqual({});
    expect(fold.headSeq).toBe(7);
  });

  it('refuses an op of another group, and gives payments their effect and comments none', () => {
    const fold = emptyFold(GROUP);
    const other = { ...(threeSeats().ops[0] as OpRecord), group_id: E1 };
    expect(() => applyOp(fold, other)).toThrow('wrong_group');
    expect(effectOf('payment', PAYMENT)).toEqual({ USD: { [S3]: 333, [S1]: -333 } });
    expect(effectOf('comment', { on: E1, text: 'Nice' })).toBeNull();
  });
});
