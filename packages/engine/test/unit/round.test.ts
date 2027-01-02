import { describe, expect, it } from 'vitest';
import { ratio } from '../../src/money/rational';
import { allocate, bySeatId } from '../../src/money/round';

const [S1, S2, S3, S4] = ['s000000001', 's000000002', 's000000003', 's000000004'] as const;
const E1 = '0199f2a0-0000-7000-8000-000000000001';
const E2 = '0199f2a0-0000-7000-8000-000000000002';
const E5 = '0199f2a0-0000-7000-8000-000000000005';

describe('allocate (spec 7.7, T7)', () => {
  it('gives the leftover cent of 10.01 over shares 2, 1, 1 to the largest remainder, never the rotation', () => {
    // Exact shares 500.5, 250.25 and 250.25 cents floor to 500, 250 and 250; 1 cent is left and the
    // 0.5 remainder is largest. E2's rotation would start at the third seat.
    const shares = new Map([
      [S1, ratio(1001n * 2n, 4n)],
      [S2, ratio(1001n, 4n)],
      [S3, ratio(1001n, 4n)],
    ]);
    expect(allocate(1001n, shares, E2)).toEqual(
      new Map([
        [S1, 501n],
        [S2, 250n],
        [S3, 250n],
      ]),
    );
  });

  it('breaks a full tie by the rotation: 10.00 over three equal seats', () => {
    const third = ratio(1000n, 3n);
    const shares = new Map([
      [S1, third],
      [S2, third],
      [S3, third],
    ]);
    expect(allocate(1000n, shares, E1)).toEqual(
      new Map([
        [S1, 333n],
        [S2, 334n],
        [S3, 333n],
      ]),
    );
    expect(allocate(1000n, shares, E2)).toEqual(
      new Map([
        [S1, 333n],
        [S2, 333n],
        [S3, 334n],
      ]),
    );
    expect(allocate(1000n, shares, E5)).toEqual(
      new Map([
        [S1, 334n],
        [S2, 333n],
        [S3, 333n],
      ]),
    );
  });

  it('walks past seats outside a tie: 1.01 over shares 1, 2, 2, 4', () => {
    // Exact 101/9, 202/9, 202/9 and 404/9 floor to 11, 22, 22 and 44; 2 units are left. The 8/9
    // remainder takes one; the two 4/9 remainders tie for the other. E2 starts the walk at the
    // fourth seat (s4, s1, then s2); E1 at the third (s3 first).
    const shares = new Map([
      [S1, ratio(101n, 9n)],
      [S2, ratio(202n, 9n)],
      [S3, ratio(202n, 9n)],
      [S4, ratio(404n, 9n)],
    ]);
    expect(allocate(101n, shares, E2)).toEqual(
      new Map([
        [S1, 11n],
        [S2, 23n],
        [S3, 22n],
        [S4, 45n],
      ]),
    );
    expect(allocate(101n, shares, E1)).toEqual(
      new Map([
        [S1, 11n],
        [S2, 22n],
        [S3, 23n],
        [S4, 45n],
      ]),
    );
  });

  it('counts a zero-share seat in n: 10.01 over shares 1, 1, 0', () => {
    // Exact shares 1001 * 1/2 = 500.5, 500.5 and 0 floor to 500, 500 and 0; 1 unit is left, and the
    // first two seats tie at 0.5. E1's hash 0x01eaee32 is 32173618: mod 3 it is 1, so the walk over
    // all three seats starts at the second, which takes the unit. Over the two paying seats alone
    // it would be 0 (the hash is even), and the first seat would take it: 501, 500, 0.
    const shares = new Map([
      [S1, ratio(1001n, 2n)],
      [S2, ratio(1001n, 2n)],
      [S3, ratio(0n, 1n)],
    ]);
    expect(allocate(1001n, shares, E1)).toEqual(
      new Map([
        [S1, 500n],
        [S2, 501n],
        [S3, 0n],
      ]),
    );
  });

  it('answers in seat id order whatever order the shares come in', () => {
    const third = ratio(1000n, 3n);
    const shares = new Map([
      [S3, third],
      [S1, third],
      [S2, third],
    ]);
    expect([...allocate(1000n, shares, E1)]).toEqual([
      [S1, 333n],
      [S2, 334n],
      [S3, 333n],
    ]);
  });

  it('hands out nothing when every share is whole', () => {
    const shares = new Map([
      [S1, ratio(300n, 1n)],
      [S2, ratio(600n, 1n)],
    ]);
    expect(allocate(900n, shares, E1)).toEqual(
      new Map([
        [S1, 300n],
        [S2, 600n],
      ]),
    );
  });

  it('floors a negative share toward minus infinity before handing out units', () => {
    // -2.5 and 3.5 floor to -3 and 3, leaving 1 unit; the remainders tie at 0.5, and E1 starts at
    // the first of the two seats (hash mod 2 is 0).
    const shares = new Map([
      [S1, ratio(-5n, 2n)],
      [S2, ratio(7n, 2n)],
    ]);
    expect(allocate(1n, shares, E1)).toEqual(
      new Map([
        [S1, -2n],
        [S2, 3n],
      ]),
    );
  });

  it('takes fractions that are not in lowest terms, with one denominator or several', () => {
    // 10.01 over shares 2, 1, 1 once more: 500.5, 250.25 and 250.25.
    const owed = new Map([
      [S1, 501n],
      [S2, 250n],
      [S3, 250n],
    ]);
    const one = new Map([
      [S1, { n: 2_002_000n, d: 4_000n }],
      [S2, { n: 1_001_000n, d: 4_000n }],
      [S3, { n: 1_001_000n, d: 4_000n }],
    ]);
    const several = new Map([...one, [S3, { n: 2_002n, d: 8n }], [S1, { n: 5_005n, d: 10n }]]);
    expect(allocate(1001n, one, E2)).toEqual(owed);
    expect(allocate(1001n, several, E2)).toEqual(owed);
    // A tie that only shows once both are brought to one denominator: 1/2 and 2/4.
    const tie = new Map([
      [S1, { n: 1n, d: 2n }],
      [S2, { n: 2n, d: 4n }],
    ]);
    expect([...allocate(1n, tie, E1).values(), ...allocate(1n, tie, E2).values()]).toEqual([
      ...allocate(1n, new Map([...tie].map(([s]) => [s, ratio(1n, 2n)])), E1).values(),
      ...allocate(1n, new Map([...tie].map(([s]) => [s, ratio(1n, 2n)])), E2).values(),
    ]);
  });

  it('refuses shares that do not add up to the total exactly, and an empty split', () => {
    const over = { n: 1_000n, d: 4n };
    const four = (last: bigint) =>
      new Map([S1, S2, S3, S4].map((s) => [s, s === S4 ? { n: last, d: 4n } : over]));
    expect(() => allocate(1000n, four(1_000n), E1)).not.toThrow();
    for (const last of [999n, 1_001n, 1_004n])
      expect(() => allocate(1000n, four(last), E1), String(last)).toThrow('bad_shares');
    expect(() => allocate(1000n, new Map([[S1, ratio(999n, 1n)]]), E1)).toThrow('bad_shares');
    // 1000.5 truncates to the total, and 1000/3 has the total as its numerator: both are fractions.
    expect(() => allocate(1000n, new Map([[S1, ratio(2001n, 2n)]]), E1)).toThrow('bad_shares');
    expect(() => allocate(1000n, new Map([[S1, ratio(1000n, 3n)]]), E1)).toThrow('bad_shares');
    expect(() => allocate(0n, new Map(), E1)).toThrow('no_seats');
  });
});

describe('bySeatId', () => {
  it('orders by code units: digits before letters, and never by locale', () => {
    expect(['b0', 'a9', '9z'].sort(bySeatId)).toEqual(['9z', 'a9', 'b0']);
    // "B" is U+0042 and "a" is U+0061; a locale puts a before B.
    expect(['a', 'B'].sort(bySeatId)).toEqual(['B', 'a']);
    expect(bySeatId('a', 'a')).toBe(0);
  });
});
