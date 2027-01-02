import { everyCommandsArb, runScript, SCRIPT_GROUP, SCRIPT_SEATS } from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, expect, inject, it } from 'vitest';
import {
  applyOp,
  balancesOf,
  emptyFold,
  foldFromHeads,
  foldOps,
  redactionsOf,
  type GroupFold,
  type Head,
  type SeenRedaction,
  type StoredFold,
} from '../../src/fold/fold';
import { redactOp } from '../../src/fold/history';
import type { OpRecord } from '../../src/schemas/op';
import type { RedactState, SeatState } from '../../src/schemas/states';

const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
const S1 = 's000000001';

/** What a phone stores of a fold and reads back later, its redactions in the order given. */
function stored(fold: GroupFold, order: (list: SeenRedaction[]) => SeenRedaction[]): StoredFold {
  const { headSeq, group } = fold;
  const [seats, entities] = [[...fold.seats], [...fold.entities]];
  const redactions = order([...fold.redactions.values()].flat());
  return JSON.parse(JSON.stringify({ headSeq, group, seats, entities, redactions })) as StoredFold;
}

/** Every head, without the effect of a deleted one: that is only what one fold last saw. */
function heads(fold: GroupFold): unknown {
  const view = (map: ReadonlyMap<string, Head>): unknown =>
    Object.fromEntries(
      [...map].map(([id, head]) => [id, head.deleted ? { ...head, effect: null } : head]),
    );
  return {
    headSeq: fold.headSeq,
    group: fold.group,
    seats: view(fold.seats),
    entities: view(fold.entities),
    redactions: fold.redactions,
  };
}

describe('foldFromHeads', () => {
  it('goes on from stored heads as a fold that never stopped', () => {
    const reached = new Map<string, number>();
    const reach = (what: string, there: boolean): unknown =>
      there && reached.set(what, (reached.get(what) ?? 0) + 1);
    fc.assert(
      fc.property(everyCommandsArb, fc.nat(), fc.boolean(), (commands, pick, back) => {
        // The last redaction lists ops on both sides of the cut, older copies of which follow it.
        const script = runScript(SCRIPT_GROUP, commands);
        const stale = JSON.parse(JSON.stringify(script.ops)) as OpRecord[];
        script.redact({ id: SCRIPT_SEATS[0], kind: 'seat' }, { name: 'Former member' });
        const cut = pick % (script.ops.length + 1);
        const first = foldOps(SCRIPT_GROUP, script.ops.slice(0, cut));
        const resumed = foldFromHeads(
          SCRIPT_GROUP,
          stored(first, (list) => (back ? list.reverse() : list)),
        );
        expect(heads(resumed)).toEqual(heads(first));
        expect(balancesOf(resumed)).toEqual(balancesOf(first));
        const unbroken = foldOps(SCRIPT_GROUP, script.ops);
        for (const op of [...script.ops.slice(cut), ...stale]) applyOp(resumed, op);
        expect(heads(resumed)).toEqual(heads(unbroken));
        expect(balancesOf(resumed)).toEqual(balancesOf(unbroken));
        // A stored op rewritten by the redactions seen is the op as the Worker now has it.
        for (const op of stale) {
          const seen = redactionsOf(unbroken, op).reduce(redactOp, op);
          expect(seen).toEqual({ ...script.ops[op.seq - 1], redacted_at: op.redacted_at });
        }
        // What the first part held, so that the second had to go on from it.
        const seats = [...first.seats.values()].map((head) => head.state as Partial<SeatState>);
        const entities = [...first.entities.values()];
        const seen = [...first.redactions.values()].flat().map(({ r }) => r);
        reach(
          'a deleted bill',
          entities.some((head) => head.deleted),
        );
        reach(
          'a comment',
          entities.some((head) => head.kind === 'comment'),
        );
        reach(
          'a merged name',
          seats.some((seat) => seat.st === 'merged'),
        );
        reach(
          'a claimed name',
          seats.some((seat) => seat.acct !== undefined),
        );
        reach(
          'a forgotten name',
          seen.some((r) => r.unset?.includes('hh') === true),
        );
        reach(
          'an erased comment',
          seen.some((r) => r.ek === 'comment'),
        );
        reach(
          'an erased bill',
          seen.some((r) => r.ek === 'expense'),
        );
      }),
      { numRuns: 100, seed: inject('fcSeed') },
    );
    // Every case that matters came up in more than a few of the runs.
    expect([...reached.keys()].sort()).toEqual([
      'a claimed name',
      'a comment',
      'a deleted bill',
      'a forgotten name',
      'a merged name',
      'an erased bill',
      'an erased comment',
    ]);
    for (const [what, runs] of reached) expect(runs, what).toBeGreaterThan(5);
  });

  it('counts no effect of a deleted head, and leaves the stored rows alone', () => {
    const effect = { USD: { [S1]: 500, s000000002: -500 } };
    const bill = {
      kind: 'expense',
      rev: 2,
      lastSeq: 4,
      state: { d: 'Dinner' },
      deleted: false,
      effect,
    } as const;
    const seat: Head = {
      kind: 'seat',
      rev: 1,
      lastSeq: 2,
      state: { name: 'Priya', st: 'active' },
      deleted: false,
      effect: null,
    };
    const fold = foldFromHeads(GROUP, {
      headSeq: 5,
      group: null,
      seats: [[S1, seat]],
      entities: [
        ['live', bill],
        ['deleted', { ...bill, deleted: true }],
      ],
      redactions: [],
    });
    expect(balancesOf(fold)).toEqual(effect);
    applyOp(fold, redactEvent(6, { e: S1, ek: 'seat', seqs: [2], set: { name: 'Former member' } }));
    expect(fold.seats.get(S1)?.state).toEqual({ name: 'Former member', st: 'active' });
    expect(seat.state).toEqual({ name: 'Priya', st: 'active' });
    applyOp(fold, redactEvent(7, { e: 'live', ek: 'expense', seqs: [4], set: { d: '(erased)' } }));
    expect(fold.entities.get('live')?.state).toEqual({ d: '(erased)' });
    expect(bill.state).toEqual({ d: 'Dinner' });
  });
});

/** A redact event at a seq. */
function redactEvent(seq: number, state: RedactState): OpRecord {
  const [create] = runScript(GROUP, []).ops as [OpRecord];
  return { ...create, seq, kind: 'redact', entity_kind: 'event', rev: 0, state };
}

describe('the redactions of a fold', () => {
  it('answers oldest first for each op, whatever order they came in, each event once', () => {
    const seen = [1, 2, 3, 4].map((n): SeenRedaction => ({
      seq: 10 + n,
      r: { e: S1, ek: 'seat', seqs: n === 3 ? [9] : [2, 3], set: { name: `Name ${n}` } },
    }));
    const [a, b, c, d] = seen as [SeenRedaction, SeenRedaction, SeenRedaction, SeenRedaction];
    for (const order of [
      [a, b, c, d],
      [d, c, b, a],
      [c, a, d, b, a, d, c],
    ]) {
      const empty = { headSeq: 0, group: null, seats: [], entities: [] };
      const loaded = foldFromHeads(GROUP, { ...empty, redactions: order });
      const applied = emptyFold(GROUP);
      for (const { seq, r } of order) applyOp(applied, redactEvent(seq, r));
      for (const fold of [loaded, applied]) {
        expect(fold.redactions.get(S1)).toEqual(seen);
        const key = { entity_kind: 'seat', entity_id: S1 } as const;
        expect(redactionsOf(fold, { ...key, seq: 2 })).toEqual([a.r, b.r, d.r]);
        expect(redactionsOf(fold, { ...key, seq: 9 })).toEqual([c.r]);
        expect(redactionsOf(fold, { ...key, seq: 4 })).toEqual([]);
      }
    }
  });

  describe('among 5,000 redactions of 5,000 entities', () => {
    const id = (n: number): string => `0199f2a0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
    let reads = 0;
    const redactions = Array.from({ length: 5_000 }, (_, n): SeenRedaction => {
      const state: RedactState = { e: id(n), ek: 'expense', seqs: [n + 1], set: { d: '(erased)' } };
      return {
        seq: 10_000 + n,
        get r(): RedactState {
          reads += 1;
          return state;
        },
      };
    });
    const fold = foldFromHeads(GROUP, {
      headSeq: 0,
      group: null,
      seats: [],
      entities: [],
      redactions,
    });

    // The time limit is the test's own, so no clock is read here.
    it('finds those of 300 ops in under 50 ms and reads no other entity', { timeout: 50 }, () => {
      reads = 0;
      let found = 0;
      for (let n = 0; n < 300; n += 1) {
        const op = { entity_kind: 'expense', entity_id: id(n), seq: n + 1 } as const;
        found += redactionsOf(fold, op).length;
      }
      expect(found).toBe(300);
      expect(reads).toBeLessThanOrEqual(900);
    });
  });
});
