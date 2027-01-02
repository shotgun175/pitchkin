import { describe, expect, it } from 'vitest';
import { ratio } from '../../src/money/rational';
import type { ExpenseState, Split } from '../../src/schemas/expense';
import { checkExpense, computeOwed, equalShares, weightedShares } from '../../src/splits/owed';

const [S1, S2, S3] = ['s000000001', 's000000002', 's000000003'] as const;
const E1 = '0199f2a0-0000-7000-8000-000000000001';
const E2 = '0199f2a0-0000-7000-8000-000000000002';

// 10.00 USD over three seats: floors of 333 leave 1 cent, and E1's rotation starts at the second seat.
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

describe('exact shares (spec 7.8)', () => {
  it('splits a total equally over the listed seats', () => {
    const third = ratio(1000n, 3n);
    expect(equalShares(1000n, [S1, S2, S3])).toEqual(
      new Map([
        [S1, third],
        [S2, third],
        [S3, third],
      ]),
    );
  });

  it('splits a total pro rata to weights in thousandths, and answers null when no weight is above zero', () => {
    // 2002000/4000 is 500.5 and 1001000/4000 is 250.25: one denominator, the sum of the weights.
    expect(weightedShares(1001n, { [S1]: 2000, [S2]: 1000, [S3]: 1000 })).toEqual(
      new Map([
        [S1, { n: 2_002_000n, d: 4_000n }],
        [S2, { n: 1_001_000n, d: 4_000n }],
        [S3, { n: 1_001_000n, d: 4_000n }],
      ]),
    );
    expect(weightedShares(5n, { [S1]: 0, [S2]: 0 })).toBeNull();
  });
});

describe('computeOwed (spec 7.7, 7.8)', () => {
  it('splits an equal bill by the rounding rule, the extra cent following the entity id', () => {
    const split: Split = { m: 'equal', in: { seats: [S1, S2, S3] } };
    expect(computeOwed(split, 1000, E1)).toEqual({
      ok: true,
      owed: { [S1]: 333, [S2]: 334, [S3]: 333 },
    });
    expect(computeOwed(split, 1000, E2)).toEqual({
      ok: true,
      owed: { [S1]: 333, [S2]: 333, [S3]: 334 },
    });
  });

  it('gives the leftover cent of 10.01 over shares 2, 1, 1 to the largest remainder', () => {
    const split: Split = { m: 'shares', in: { [S1]: 2000, [S2]: 1000, [S3]: 1000 } };
    expect(computeOwed(split, 1001, E2)).toEqual({
      ok: true,
      owed: { [S1]: 501, [S2]: 250, [S3]: 250 },
    });
  });

  it('reads 1.5 shares as 1500 and lists a seat with zero shares at 0', () => {
    expect(computeOwed({ m: 'shares', in: { [S1]: 1500, [S2]: 1000, [S3]: 0 } }, 1000, E1)).toEqual(
      {
        ok: true,
        owed: { [S1]: 600, [S2]: 400, [S3]: 0 },
      },
    );
  });

  it('answers shares_zero when no share is above zero', () => {
    expect(computeOwed({ m: 'shares', in: { [S1]: 0 } }, 1000, E1)).toEqual({
      ok: false,
      issues: [{ path: 'split.in', code: 'shares_zero' }],
    });
  });

  it('leaves every other method to piece 2', () => {
    const others: Split[] = [
      { m: 'exact', in: { [S1]: 1000 } },
      { m: 'percent', in: { [S1]: 10_000 } },
      { m: 'adjust', in: { seats: [S1], adj: {} } },
      { m: 'items', in: null },
      { m: 'net', in: { [S1]: 5, [S2]: -5 } },
    ];
    for (const split of others) {
      expect(computeOwed(split, 1000, E1), split.m).toEqual({
        ok: false,
        issues: [{ path: 'split.m', code: 'method_not_supported' }],
      });
    }
  });
});

describe('checkExpense, the recheck every write passes (spec 7.7)', () => {
  it('accepts a bill whose payers add up and whose owed amounts are what the engine computes', () => {
    expect(checkExpense(BILL, E1)).toEqual([]);
  });

  it('keeps accepting it after edits of the description, notes, category or date', () => {
    expect(
      checkExpense(
        {
          ...BILL,
          d: 'Lake dinner',
          notes: 'Paid at the door',
          cat: 'food.drinks',
          date: '2026-10-16',
        },
        E1,
      ),
    ).toEqual([]);
  });

  it('refuses payers that do not add up to the total', () => {
    expect(checkExpense({ ...BILL, pay: [{ s: S1, a: 999 }] }, E1)).toEqual([
      { path: 'pay', code: 'pay_sum' },
    ]);
  });

  it('refuses 1 cent moved between seats, naming the first seat that differs', () => {
    expect(checkExpense({ ...BILL, owed: { [S1]: 334, [S2]: 333, [S3]: 333 } }, E1)).toEqual([
      { path: `owed.${S1}`, code: 'owed_mismatch' },
    ]);
  });

  it('refuses owed amounts that leave out a seat of the split or add one', () => {
    expect(checkExpense({ ...BILL, owed: { [S1]: 333, [S2]: 667 } }, E1)).toEqual([
      { path: `owed.${S2}`, code: 'owed_mismatch' },
    ]);
    // Every amount that is there is exact, so only the seat left out can be the mismatch.
    expect(checkExpense({ ...BILL, owed: { [S1]: 333, [S2]: 334 } }, E1)).toEqual([
      { path: `owed.${S3}`, code: 'owed_mismatch' },
    ]);
    expect(checkExpense({ ...BILL, owed: { ...BILL.owed, s000000004: 0 } }, E1)).toEqual([
      { path: 'owed.s000000004', code: 'owed_mismatch' },
    ]);
  });

  it('refuses a converted, recurring or bundled bill, for now', () => {
    const fx = {
      cur0: 'USD',
      tot0: 0,
      split0: { m: 'equal' as const, in: { seats: ['s000000009'] } },
      rate: '0',
      day: '2026-10-15',
    };
    const unsupported = (path: string): unknown => ({ path, code: 'field_not_supported' });
    expect(checkExpense({ ...BILL, fx }, E1)).toEqual([unsupported('fx')]);
    expect(checkExpense({ ...BILL, rec: { id: E1, n: 1 } }, E1)).toEqual([unsupported('rec')]);
    expect(checkExpense({ ...BILL, bundle: E1 }, E1)).toEqual([unsupported('bundle')]);
    expect(checkExpense({ ...BILL, fx, bundle: E1 }, E1)).toEqual([
      unsupported('fx'),
      unsupported('bundle'),
    ]);
  });

  it('refuses a refund and a method the skeleton does not compute, for now', () => {
    expect(checkExpense({ ...BILL, ref: 1 }, E1)).toEqual([
      { path: 'ref', code: 'refund_not_supported' },
    ]);
    expect(checkExpense({ ...BILL, split: { m: 'exact', in: { [S1]: 1000 } } }, E1)).toEqual([
      { path: 'split.m', code: 'method_not_supported' },
    ]);
  });
});
