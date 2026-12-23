import { describe, expect, it } from 'vitest';
import { addRational, compareRational, floorOf, ratio } from '../../src/money/rational';

describe('fractions (spec 7.7)', () => {
  it('keeps lowest terms with a positive denominator', () => {
    expect(ratio(6n, -4n)).toEqual({ n: -3n, d: 2n });
    expect(ratio(-2n, -4n)).toEqual({ n: 1n, d: 2n });
    expect(ratio(0n, 5n)).toEqual({ n: 0n, d: 1n });
  });

  it('refuses a zero denominator', () => {
    expect(() => ratio(1n, 0n)).toThrow('bad_shares');
  });

  it('adds exactly', () => {
    expect(addRational(ratio(1n, 3n), ratio(1n, 6n))).toEqual({ n: 1n, d: 2n });
    expect(addRational(ratio(-1n, 2n), ratio(1n, 2n))).toEqual({ n: 0n, d: 1n });
  });

  it('floors toward minus infinity', () => {
    expect(floorOf(ratio(7n, 2n))).toBe(3n);
    expect(floorOf(ratio(-7n, 2n))).toBe(-4n);
    expect(floorOf(ratio(-6n, 2n))).toBe(-3n);
    expect(floorOf(ratio(0n, 3n))).toBe(0n);
  });

  it('compares like a sort comparator', () => {
    expect(compareRational(ratio(1n, 3n), ratio(2n, 6n))).toBe(0);
    expect(compareRational(ratio(1n, 3n), ratio(1n, 2n))).toBe(-1);
    expect(compareRational(ratio(1n, 2n), ratio(1n, 3n))).toBe(1);
  });
});
