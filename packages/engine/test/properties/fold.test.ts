import {
  billArb,
  checkProperty,
  commandsArb,
  runScript,
  SCRIPT_GROUP,
  SCRIPT_SEATS,
  scriptArb,
  type GroupScript,
} from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addEffect, expenseEffect, type Effect } from '../../src/fold/effects';
import {
  applyOp,
  balancesOf,
  effectOf,
  foldOps,
  type GroupFold,
  type Head,
} from '../../src/fold/fold';
import { isUndoable } from '../../src/fold/history';
import type { OpRecord } from '../../src/schemas/op';

/** What a person can see of a fold: heads without the effect cache a deleted head keeps, balances and purged files. */
function viewOf(fold: GroupFold): unknown {
  const heads = (map: ReadonlyMap<string, Head>): unknown =>
    Object.fromEntries(
      [...map].map(([id, head]) => [
        id,
        { state: head.state, rev: head.rev, lastSeq: head.lastSeq, deleted: head.deleted },
      ]),
    );
  const group =
    fold.group === null
      ? null
      : { state: fold.group.state, lastSeq: fold.group.lastSeq, deleted: fold.group.deleted };
  return {
    headSeq: fold.headSeq,
    group,
    seats: heads(fold.seats),
    entities: heads(fold.entities),
    balances: balancesOf(fold),
    purged: [...fold.purgedFiles].sort(),
  };
}

/** Overlapping, repeated pages that start at from and cover every later op, as pulls and resent responses do (spec 8.9). */
const pagesArb = fc.array(
  fc.tuple(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 1, max: 8 }), fc.boolean()),
  { maxLength: 40 },
);
function pagesOf(
  ops: readonly OpRecord[],
  from: number,
  steps: readonly (readonly [number, number, boolean])[],
): OpRecord[][] {
  const pages: OpRecord[][] = [];
  let covered = from - 1;
  for (const [back, length, resend] of steps) {
    if (covered >= ops.length) break;
    const page = ops.slice(Math.max(0, covered - back), Math.min(ops.length, covered + length));
    pages.push(page);
    if (resend) pages.push(page);
    covered = Math.min(ops.length, covered + length);
  }
  if (covered < ops.length) pages.push(ops.slice(Math.max(0, covered)));
  return pages;
}

/** Sums effects into one effect. */
function total(effects: Iterable<Effect | null>): Effect {
  const sum: Effect = {};
  for (const effect of effects) if (effect !== null) addEffect(sum, effect, 1);
  return sum;
}

/** The ops of a script whose head can be undone, as [entity id, head op]. */
function undoable(script: GroupScript): [string, OpRecord][] {
  return [...new Set(script.ops.map((op) => op.entity_id))].flatMap((id): [string, OpRecord][] => {
    const head = script.head(id);
    return head !== undefined &&
      isUndoable(head.kind) &&
      (head.prev_seq !== null || head.entity_kind === 'expense')
      ? [[id, head]]
      : [];
  });
}

describe('effects (spec 7.9, M1, M5)', () => {
  it('M1: every bill effect sums to zero in its currency', () => {
    checkProperty(
      fc.property(billArb, ({ state }) => {
        for (const seats of Object.values(expenseEffect(state)))
          expect(Object.values(seats).reduce((a, b) => a + b, 0)).toBe(0);
      }),
    );
  });

  it('M5: reversing the payers or the owed keys never changes the effect', () => {
    checkProperty(
      fc.property(billArb, ({ state }) => {
        const shuffled = {
          ...state,
          pay: [...state.pay].reverse(),
          owed: Object.fromEntries(Object.entries(state.owed).reverse()),
        };
        expect(expenseEffect(shuffled)).toEqual(expenseEffect(state));
      }),
    );
  });
});

describe('the fold (spec 7.10, 7.11, M10, T3)', () => {
  it('M10: balances equal the sum of live effects and the running sum of deltas, and stay zero-sum', () => {
    checkProperty(
      fc.property(scriptArb, (script) => {
        const fold = foldOps(script.groupId, []);
        for (const op of script.ops)
          expect(applyOp(fold, op), `seq ${op.seq}`).toEqual(op.delta ?? {});
        const live = [...fold.entities.values()]
          .filter((head) => !head.deleted)
          .map((head) => effectOf(head.kind, head.state));
        expect(balancesOf(fold)).toEqual(total(live));
        expect(balancesOf(fold)).toEqual(total(script.ops.map((op) => op.delta)));
        for (const seats of Object.values(balancesOf(fold)))
          expect(Object.values(seats).reduce((a, b) => a + b, 0)).toBe(0);
      }),
    );
  });

  it('M10: undo of a head restores its state and the balances exactly, and undo of the undo is the original', () => {
    checkProperty(
      fc.property(commandsArb, fc.nat(), (commands, pick) => {
        const script = runScript(SCRIPT_GROUP, commands);
        const targets = undoable(script);
        if (targets.length === 0) return;
        const [id, target] = targets[pick % targets.length] as [string, OpRecord];
        const before = foldOps(script.groupId, script.ops);
        const was = before.entities.get(id) ?? before.seats.get(id);
        const prior =
          target.prev_seq === null ? null : (script.ops[target.prev_seq - 1] as OpRecord);
        script.undoHead(id);
        const undone = foldOps(script.groupId, script.ops);
        const expected = total([balancesOf(before)]);
        addEffect(expected, target.delta ?? {}, -1);
        expect(balancesOf(undone)).toEqual(expected);
        const now = undone.entities.get(id) ?? undone.seats.get(id);
        if (prior === null) expect(now?.deleted).toBe(true);
        else expect(now?.state).toEqual(prior.state);
        script.undoHead(id);
        const redone = foldOps(script.groupId, script.ops);
        expect(balancesOf(redone)).toEqual(balancesOf(before));
        expect((redone.entities.get(id) ?? redone.seats.get(id))?.state).toEqual(was?.state);
      }),
    );
  });

  it('M10: deleting a bill and restoring it is the identity', () => {
    checkProperty(
      fc.property(commandsArb, fc.nat(), (commands, pick) => {
        const script = runScript(SCRIPT_GROUP, commands);
        const live = [...foldOps(script.groupId, script.ops).entities].filter(
          ([, head]) => !head.deleted,
        );
        if (live.length === 0) return;
        const [id] = live[pick % live.length] as [string, Head];
        const before = foldOps(script.groupId, script.ops);
        script.deleteBill(id);
        script.undoHead(id);
        const after = foldOps(script.groupId, script.ops);
        expect(balancesOf(after)).toEqual(balancesOf(before));
        expect(after.entities.get(id)?.state).toEqual(before.entities.get(id)?.state);
        expect(after.entities.get(id)?.deleted).toBe(false);
      }),
    );
  });

  it('T3: overlapping, repeated pages and stale pages arriving late fold to the clean state (Review Focus 2)', () => {
    checkProperty(
      fc.property(
        scriptArb,
        pagesArb,
        fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: 3 }),
        (script, steps, late) => {
          const clean = foldOps(script.groupId, script.ops);
          const paged = foldOps(script.groupId, pagesOf(script.ops, 1, steps).flat());
          for (const [start, length] of late) {
            const from = start % script.ops.length;
            for (const op of script.ops.slice(from, from + 1 + (length % 8))) applyOp(paged, op);
          }
          expect(viewOf(paged)).toEqual(viewOf(clean));
        },
      ),
    );
  });

  it('T3: heads in any order give the balances of seq order, or the same overflow', () => {
    /** The balances, or the code of the error that stands in for them. */
    const outcome = (groupId: string, ops: readonly OpRecord[]): unknown => {
      try {
        return balancesOf(foldOps(groupId, ops));
      } catch (error) {
        return (error as Error).message;
      }
    };
    const huge = fc.oneof(
      fc.constantFrom(Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER),
      fc.integer({ min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }),
    );
    checkProperty(
      fc.property(
        commandsArb,
        fc.array(huge, { maxLength: 6 }),
        fc.array(fc.nat(), { maxLength: 60 }),
        (commands, amounts, order) => {
          const script = runScript(SCRIPT_GROUP, commands);
          const [payer, other] = SCRIPT_SEATS;
          // Net rows far past a real bill, so that a few of them pass the safe integers part way.
          const rows = [...amounts, ...amounts.map((n) => -n)].map((n, index): OpRecord => {
            const seq = script.ops.length + 1 + index;
            const state = { cur: 'USD', split: { m: 'net', in: { [payer]: n, [other]: -n } } };
            const base = script.ops[0] as OpRecord;
            return { ...base, seq, entity_kind: 'expense', entity_id: `net ${index}`, state };
          });
          const heads = new Map([...script.ops, ...rows].map((op) => [op.entity_id, op]));
          const inOrder = [...heads.values()].sort((a, b) => a.seq - b.seq);
          const shuffled = inOrder
            .map((op, index) => [order[index] ?? index, op] as const)
            .sort(([a], [b]) => a - b)
            .map(([, op]) => op);
          const expected = outcome(script.groupId, inOrder);
          expect(outcome(script.groupId, shuffled)).toEqual(expected);
          expect(expected).toEqual(outcome(script.groupId, script.ops));
          expect(outcome(script.groupId, inOrder.slice(0, -1))).toEqual(
            outcome(script.groupId, inOrder.slice(0, -1).reverse()),
          );
        },
      ),
    );
  });

  it('T3: copies of ops made before a redaction, arriving in any order with the redact event, fold to the redacted state', () => {
    checkProperty(
      fc.property(
        commandsArb,
        fc.nat(),
        fc.array(fc.nat(), { maxLength: 60 }),
        (commands, seatPick, order) => {
          const script = runScript(SCRIPT_GROUP, commands);
          const stale = JSON.parse(JSON.stringify(script.ops)) as OpRecord[];
          script.redact(
            { id: SCRIPT_SEATS[seatPick % SCRIPT_SEATS.length] as string, kind: 'seat' },
            { name: 'Former member' },
          );
          const clean = foldOps(script.groupId, script.ops);
          const mixed = [...stale, script.ops.at(-1) as OpRecord, ...script.ops]
            .map((op, index) => [order[index] ?? index, op] as const)
            .sort(([a], [b]) => a - b)
            .map(([, op]) => op);
          const late = foldOps(script.groupId, mixed);
          for (const op of stale) applyOp(late, op);
          expect(viewOf(late)).toEqual(viewOf(clean));
        },
      ),
    );
  });

  it('T3: a bootstrap of heads and events in any order, before or after the pulls, folds to the clean state (Review Focus 2)', () => {
    checkProperty(
      fc.property(
        scriptArb,
        fc.nat(),
        fc.nat(),
        fc.array(fc.nat()),
        pagesArb,
        fc.boolean(),
        (script, cutPick, fromPick, order, steps, bootstrapLate) => {
          const cut = cutPick % (script.ops.length + 1);
          const known = script.ops.slice(0, cut);
          const heads = new Map<string, OpRecord>();
          for (const op of known) if (op.entity_kind !== 'event') heads.set(op.entity_id, op);
          const bootstrap = [...heads.values(), ...known.filter((op) => op.entity_kind === 'event')]
            .map((op, index) => [order[index] ?? index, op] as const)
            .sort(([a], [b]) => a - b)
            .map(([, op]) => op);
          const from = bootstrapLate ? 1 : 1 + (fromPick % (cut + 1));
          const pulls = pagesOf(script.ops, from, steps).flat();
          const fold = foldOps(
            script.groupId,
            bootstrapLate ? [...pulls, ...bootstrap] : [...bootstrap, ...pulls],
          );
          expect(viewOf(fold)).toEqual(viewOf(foldOps(script.groupId, script.ops)));
        },
      ),
    );
  });
});
