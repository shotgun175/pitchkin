import {
  billArb,
  checkProperty,
  entityIdArb,
  seatsArb,
  splitArb,
  totalArb,
  type SkeletonSplit,
} from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_AMOUNT } from '../../src/money/amount';
import { ExpenseStateSchema } from '../../src/schemas/expense';
import { parseWith } from '../../src/schemas/issues';
import { checkExpense, computeOwed } from '../../src/splits/owed';
import { oracleHash, oracleOwed } from '../oracle/oracle';

/** The owed amounts the engine computes for a split the skeleton handles. */
function owedOf(
  split: SkeletonSplit,
  tot: number,
  entityId: string,
): Readonly<Record<string, number>> {
  const result = computeOwed(split, tot, entityId);
  if (!result.ok) throw new Error(result.issues.map((issue) => issue.code).join(', '));
  return result.owed;
}

/** Each seat's exact share as a numerator over one shared denominator, worked out here from the rule text. */
function exactShares(
  split: SkeletonSplit,
  tot: number,
): { readonly num: Map<string, bigint>; readonly den: bigint } {
  if (split.m === 'equal') {
    return {
      num: new Map(split.in.seats.map((seat) => [seat, BigInt(tot)])),
      den: BigInt(split.in.seats.length),
    };
  }
  let den = 0n;
  for (const weight of Object.values(split.in)) den += BigInt(weight);
  return {
    num: new Map(
      Object.entries(split.in).map(([seat, weight]) => [seat, BigInt(tot) * BigInt(weight)]),
    ),
    den,
  };
}

/** One id per rotation start 0 to n-1, found by counting through ids in order (spec 12.3, M4b). */
const COVERING = new Map<number, string[]>();
function idsCoveringStarts(n: number): string[] {
  const known = COVERING.get(n);
  if (known !== undefined) return known;
  const byStart = new Map<number, string>();
  for (let counter = 1; byStart.size < n; counter += 1) {
    const id = `0199f2a0-0000-7000-8000-${counter.toString(16).padStart(12, '0')}`;
    const start = Number(oracleHash(id) % BigInt(n));
    if (!byStart.has(start)) byStart.set(start, id);
  }
  const ids = [...byStart.values()];
  COVERING.set(n, ids);
  return ids;
}

/** A string a person might type; no issue may ever repeat it (spec 7.11, M16). */
const SENTINEL = 'Sentinel 7f3a, Sam owes $40';

/** Replacement values for one field: the sentinel in every position a value or a key can take. */
const MUTATIONS: readonly unknown[] = [
  SENTINEL,
  { [SENTINEL]: 1 },
  { [SENTINEL]: -1 },
  { [SENTINEL]: SENTINEL },
  [SENTINEL],
  [{ s: SENTINEL, a: 1 }],
  { m: SENTINEL, in: {} },
  { m: 'equal', in: { seats: [SENTINEL] } },
  { m: 'equal', in: { [SENTINEL]: 1 } },
  -1,
  1.5,
  0,
  null,
  true,
  JSON.parse(`{"__proto__":"${SENTINEL}"}`),
  { constructor: SENTINEL },
  { prototype: 1 },
  { m: 'shares', in: JSON.parse(`{"s000000001":1000,"__proto__":"${SENTINEL}"}`) },
];

const FIELDS = [
  'd',
  'notes',
  'date',
  'cat',
  'cur',
  'exp',
  'tot',
  'ref',
  'pay',
  'split',
  'owed',
  'items',
  'files',
  'eng',
  SENTINEL,
];

describe('the engine against the oracle (spec 12.3)', () => {
  it('DF1: computes the same owed amounts as the oracle for every equal and shares split', () => {
    checkProperty(
      fc.property(entityIdArb, totalArb, splitArb(50), (entityId, tot, split) => {
        expect(computeOwed(split, tot, entityId)).toEqual({
          ok: true,
          owed: oracleOwed(tot, split, entityId),
        });
      }),
    );
  });
});

describe('owed amounts (spec 7.7, M2 to M7)', () => {
  it('M2: owed amounts add up to the total, payers add up to the total, and the recheck agrees', () => {
    checkProperty(
      fc.property(billArb, ({ entityId, state }) => {
        let owed = 0n;
        for (const units of Object.values(state.owed)) owed += BigInt(units);
        let paid = 0n;
        for (const payer of state.pay) paid += BigInt(payer.a);
        expect([owed, paid]).toEqual([BigInt(state.tot), BigInt(state.tot)]);
        expect(checkExpense(state, entityId)).toEqual([]);
      }),
    );
  });

  it('M2: owed names exactly the seats of the split, and a bill that leaves one out is refused there', () => {
    checkProperty(
      fc.property(billArb, fc.nat(), ({ entityId, state }, pick) => {
        const { split } = state;
        const seats = split.m === 'equal' ? split.in.seats : Object.keys(split.in ?? {});
        expect(Object.keys(state.owed).sort()).toEqual([...seats].sort());
        const missing = seats[pick % seats.length] as string;
        const owed = Object.fromEntries(
          Object.entries(state.owed).filter(([seat]) => seat !== missing),
        );
        expect(checkExpense({ ...state, owed }, entityId)).toEqual([
          { path: `owed.${missing}`, code: 'owed_mismatch' },
        ]);
      }),
    );
  });

  it('M3: each owed amount is the floor or the ceiling of its exact share, one ceiling per leftover unit', () => {
    checkProperty(
      fc.property(entityIdArb, totalArb, splitArb(50), (entityId, tot, split) => {
        const owed = owedOf(split, tot, entityId);
        const { num, den } = exactShares(split, tot);
        let floors = 0n;
        let raised = 0n;
        for (const [seat, share] of num) {
          const floor = share / den;
          const ceiling = share % den === 0n ? floor : floor + 1n;
          const units = BigInt(owed[seat] as number);
          expect(units === floor || units === ceiling, seat).toBe(true);
          floors += floor;
          if (units !== floor) raised += 1n;
        }
        expect(raised).toBe(BigInt(tot) - floors);
      }),
    );
  });

  it('M4a: seats given a leftover unit have remainders at least as large as every seat not given one', () => {
    checkProperty(
      fc.property(entityIdArb, totalArb, splitArb(50), (entityId, tot, split) => {
        const owed = owedOf(split, tot, entityId);
        const { num, den } = exactShares(split, tot);
        const given: bigint[] = [];
        const passed: bigint[] = [];
        for (const [seat, share] of num)
          (BigInt(owed[seat] as number) > share / den ? given : passed).push(share % den);
        for (const low of given) for (const high of passed) expect(low >= high).toBe(true);
      }),
    );
  });

  it('M4b: an equal split gives its leftover units to the first seats of the rotation from FNV-1a of the id', () => {
    checkProperty(
      fc.property(entityIdArb, totalArb, seatsArb(1, 50), (entityId, tot, seats) => {
        const owed = owedOf({ m: 'equal', in: { seats } }, tot, entityId);
        const sorted = [...seats].sort();
        const n = sorted.length;
        const start = Number(oracleHash(entityId) % BigInt(n));
        const extra = tot % n;
        const raised = sorted.filter((seat) => owed[seat] === Math.floor(tot / n) + 1);
        expect(raised).toEqual(sorted.filter((_, index) => (index - start + n) % n < extra));
      }),
    );
  });

  it('M4b: over ids whose rotations start at every seat, every seat receives exactly r extra units', () => {
    checkProperty(
      fc.property(totalArb, seatsArb(1, 20), (tot, seats) => {
        const n = seats.length;
        const extras = new Map(seats.map((seat) => [seat, 0]));
        for (const id of idsCoveringStarts(n)) {
          const owed = owedOf({ m: 'equal', in: { seats } }, tot, id);
          for (const seat of seats)
            extras.set(
              seat,
              (extras.get(seat) as number) + (owed[seat] as number) - Math.floor(tot / n),
            );
        }
        for (const seat of seats) expect(extras.get(seat)).toBe(tot % n);
      }),
    );
  });

  it('M5: shuffling seats, share keys or payers never changes the owed amounts or the recheck', () => {
    checkProperty(
      fc.property(billArb, fc.integer({ min: 1, max: 1_000 }), ({ entityId, state }, salt) => {
        const rotate = <T>(items: readonly T[]): T[] =>
          items.map((_, index) => items[(index + salt) % items.length] as T);
        const split =
          state.split.m === 'equal'
            ? { m: 'equal' as const, in: { seats: rotate(state.split.in.seats) } }
            : state.split.m === 'shares'
              ? {
                  m: 'shares' as const,
                  in: Object.fromEntries(rotate(Object.entries(state.split.in)).reverse()),
                }
              : state.split;
        expect(computeOwed(split, state.tot, entityId)).toEqual({ ok: true, owed: state.owed });
        expect(
          checkExpense({ ...state, split, pay: rotate(state.pay).reverse() }, entityId),
        ).toEqual([]);
      }),
    );
  });

  it('M6: an equal split over S equals shares of 1000 per seat in S', () => {
    checkProperty(
      fc.property(entityIdArb, totalArb, seatsArb(1, 50), (entityId, tot, seats) => {
        const shares = Object.fromEntries(seats.map((seat) => [seat, 1_000]));
        expect(computeOwed({ m: 'shares', in: shares }, tot, entityId)).toEqual(
          computeOwed({ m: 'equal', in: { seats } }, tot, entityId),
        );
      }),
    );
  });

  it('M7: owed amounts are never below zero, and a negative one is refused naming the seat', () => {
    checkProperty(
      fc.property(
        billArb,
        fc.integer({ min: 1, max: MAX_AMOUNT }),
        fc.nat(),
        ({ state }, minus, pick) => {
          for (const units of Object.values(state.owed)) expect(units).toBeGreaterThanOrEqual(0);
          const seats = Object.keys(state.owed).sort();
          const seat = seats[pick % seats.length] as string;
          expect(
            parseWith(ExpenseStateSchema, { ...state, owed: { ...state.owed, [seat]: -minus } }),
          ).toEqual({
            ok: false,
            issues: [{ path: `owed.${seat}`, code: 'owed_negative' }],
          });
        },
      ),
    );
  });
});

describe('schemas and the server recheck (spec 7.11, M16, M17)', () => {
  it('M16: every valid bill passes its schema and survives a JSON round trip', () => {
    checkProperty(
      fc.property(billArb, ({ state }) => {
        expect(parseWith(ExpenseStateSchema, JSON.parse(JSON.stringify(state)))).toEqual({
          ok: true,
          value: state,
        });
      }),
    );
  });

  it('M16: a single-field mutation is valid or refused with {path, code}, never with what was typed (Review Focus 5)', () => {
    checkProperty(
      fc.property(
        billArb,
        fc.constantFrom(...FIELDS),
        fc.constantFrom(...MUTATIONS),
        ({ state }, field, mutation) => {
          const result = parseWith(ExpenseStateSchema, { ...state, [field]: mutation });
          if (result.ok) return;
          expect(result.issues.length).toBeGreaterThan(0);
          for (const issue of result.issues)
            expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
          expect(JSON.stringify(result.issues)).not.toContain('Sentinel');
        },
      ),
    );
  });

  it('M17: moving 1 minor unit between seats, or changing the total alone, is refused by the recheck', () => {
    checkProperty(
      fc.property(
        billArb.filter(({ state }) => Object.keys(state.owed).length >= 2),
        fc.nat(),
        ({ entityId, state }, pick) => {
          const seats = Object.keys(state.owed).sort();
          const from = seats[pick % seats.length] as string;
          const to = seats[(pick + 1) % seats.length] as string;
          const moved = {
            ...state.owed,
            [from]: (state.owed[from] as number) - 1,
            [to]: (state.owed[to] as number) + 1,
          };
          expect(checkExpense({ ...state, owed: moved }, entityId)).not.toEqual([]);
          const tot = state.tot === MAX_AMOUNT ? state.tot - 1 : state.tot + 1;
          expect(checkExpense({ ...state, tot }, entityId)).toEqual([
            { path: 'pay', code: 'pay_sum' },
          ]);
        },
      ),
    );
  });
});
