import { afterEach, describe, expect, it, vi } from 'vitest';
import { deltaOf, expenseEffect, type Effect } from '../../src/fold/effects';
import type { ExpenseState } from '../../src/schemas/expense';
import { computeOwed } from '../../src/splits/owed';

// How much work the largest bill is, counted and not timed, so that a slow computer changes nothing.

/** How many fractions were shortened or added, which is the slow part of exact arithmetic. */
const fractions = vi.hoisted(() => ({ made: 0 }));
vi.mock('../../src/money/rational', async (original) => {
  const real = await original<typeof import('../../src/money/rational')>();
  const counted =
    <A extends unknown[], R>(run: (...args: A) => R) =>
    (...args: A): R => {
      fractions.made += 1;
      return run(...args);
    };
  return { ...real, ratio: counted(real.ratio), addRational: counted(real.addRational) };
});

const E1 = '0199f2a0-0000-7000-8000-000000000001';
const SEATS = Array.from({ length: 200 }, (_, i) => `s${String(i).padStart(9, '0')}`);
const each = (n: (i: number) => number): Record<string, number> =>
  Object.fromEntries(SEATS.map((seat, i) => [seat, n(i)]));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the work of a bill of 200 people', () => {
  it('shortens no fraction for each person, whatever the weights are', () => {
    fractions.made = 0;
    // The second are whole shares, as people type them, whose fractions could all be shortened.
    for (const weights of [each((i) => 1_000_000_000 - i * 7_919), each((i) => 1_000 * (i + 1))])
      expect(computeOwed({ m: 'shares', in: weights }, 9_999_999_999_989, E1).ok).toBe(true);
    expect(computeOwed({ m: 'equal', in: { seats: SEATS } }, 9_999_999_999_989, E1).ok).toBe(true);
    expect(fractions.made).toBeLessThan(10);
  });

  it('reads the names a few times, not once more for each name', () => {
    const real = Object.keys.bind(Object);
    let read = 0;
    vi.spyOn(Object, 'keys').mockImplementation((value: object) => {
      const keys = real(value);
      read += keys.length;
      return keys;
    });
    const effect: Effect = { USD: each((i) => i + 1) };
    expect(deltaOf(effect, effect)).toEqual({});
    // Everybody paid what they owe, so every entry comes and goes.
    const own = each(() => 5);
    const bill = { cur: 'USD', ref: 0, split: { m: 'equal' }, owed: own } as unknown;
    const pay = SEATS.map((s) => ({ s, a: 5 }));
    expect(expenseEffect({ ...(bill as ExpenseState), pay })).toEqual({});
    expect(read).toBeLessThan(10 * SEATS.length);
  });
});
