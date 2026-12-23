import { checkExpense, ExpenseStateSchema, parseWith } from '@pitchkin/engine';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { billArb, splitArb } from '../src/arb';
import { billState } from '../src/bill';

const E1 = '0199f2a0-0000-7000-8000-000000000001';
const sample = <T>(arbitrary: fc.Arbitrary<T>): T[] =>
  fc.sample(arbitrary, { numRuns: 200, seed: 1 });

describe('bills for tests (spec 12.11)', () => {
  it('builds a bill that passes the schema and the recheck', () => {
    const state = billState(E1, {
      tot: 1000,
      split: { m: 'equal', in: { seats: ['s000000001', 's000000002'] } },
      pay: [{ s: 's000000001', a: 1000 }],
    });
    expect(parseWith(ExpenseStateSchema, state)).toEqual({ ok: true, value: state });
    expect(checkExpense(state, E1)).toEqual([]);
    expect(state.owed).toEqual({ s000000001: 500, s000000002: 500 });
  });

  it('refuses a split the skeleton cannot compute, and an unknown currency', () => {
    expect(() =>
      billState(E1, {
        tot: 1000,
        split: { m: 'items', in: null },
        pay: [{ s: 's000000001', a: 1000 }],
      }),
    ).toThrow('billState: method_not_supported');
    expect(() =>
      billState(E1, {
        tot: 1,
        split: { m: 'equal', in: { seats: ['s000000001'] } },
        pay: [],
        cur: 'XAU',
      }),
    ).toThrow('billState: unknown currency');
  });

  it('makes splits with at least one share above zero, and bills whose payers add up', () => {
    for (const split of sample(splitArb(50))) {
      if (split.m === 'shares')
        expect(Object.values(split.in).some((weight) => weight > 0)).toBe(true);
    }
    for (const { entityId, state } of sample(billArb)) {
      expect(parseWith(ExpenseStateSchema, state).ok).toBe(true);
      expect(checkExpense(state, entityId)).toEqual([]);
      expect(state.pay.length).toBeGreaterThanOrEqual(1);
      expect(state.pay.length).toBeLessThanOrEqual(4);
    }
  });
});
