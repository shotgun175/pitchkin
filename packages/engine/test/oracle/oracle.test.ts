import { describe, expect, it } from 'vitest';
import { oracleHash, oracleOwed } from './oracle';

const [S1, S2, S3, S4] = ['s000000001', 's000000002', 's000000003', 's000000004'] as const;
const E1 = '0199f2a0-0000-7000-8000-000000000001';
const E2 = '0199f2a0-0000-7000-8000-000000000002';

describe('the oracle (spec 12.3)', () => {
  it('hashes ids with FNV-1a 32-bit, computed apart from the engine', () => {
    expect(oracleHash(E1)).toBe(32173618n);
    expect(oracleHash(E2)).toBe(15395999n);
  });

  it('rounds the T7 case by remainder: 10.01 over shares 2, 1, 1 is 501, 250, 250', () => {
    expect(
      oracleOwed(1001, { m: 'shares', in: { [S1]: 2000, [S2]: 1000, [S3]: 1000 } }, E2),
    ).toEqual({
      [S1]: 501,
      [S2]: 250,
      [S3]: 250,
    });
  });

  it('breaks full ties by the rotation, whatever order the seats are listed in', () => {
    expect(oracleOwed(1000, { m: 'equal', in: { seats: [S3, S1, S2] } }, E1)).toEqual({
      [S1]: 333,
      [S2]: 334,
      [S3]: 333,
    });
    expect(oracleOwed(1000, { m: 'equal', in: { seats: [S1, S2, S3] } }, E2)).toEqual({
      [S1]: 333,
      [S2]: 333,
      [S3]: 334,
    });
  });

  it('walks past seats outside a tie', () => {
    const split = { m: 'shares', in: { [S1]: 1000, [S2]: 2000, [S3]: 2000, [S4]: 4000 } } as const;
    expect(oracleOwed(101, split, E2)).toEqual({ [S1]: 11, [S2]: 23, [S3]: 22, [S4]: 45 });
    expect(oracleOwed(101, split, E1)).toEqual({ [S1]: 11, [S2]: 22, [S3]: 23, [S4]: 45 });
  });

  it('counts a zero-weight seat in n: 10.01 over shares 1, 1, 0', () => {
    // 500.5, 500.5 and 0 floor to 500, 500 and 0; 1 unit is left between two equal remainders.
    // E1's hash is 32173618: mod 3 it is 1, the second seat; mod 2 it would be 0, the first.
    expect(oracleOwed(1001, { m: 'shares', in: { [S1]: 1000, [S2]: 1000, [S3]: 0 } }, E1)).toEqual({
      [S1]: 500,
      [S2]: 501,
      [S3]: 0,
    });
  });

  it('keeps zero-weight seats in the split with nothing owed', () => {
    expect(oracleOwed(1000, { m: 'shares', in: { [S1]: 2000, [S2]: 1000, [S3]: 0 } }, E1)).toEqual({
      [S1]: 667,
      [S2]: 333,
      [S3]: 0,
    });
  });
});
