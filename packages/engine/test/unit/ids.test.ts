import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { deriveId, newEntityId, newShortId } from '../../src/ids';
import { SHORT_ID, UUID } from '../../src/schemas/common';
import { syncWeight } from '../../src/weight';

describe('ids (spec 7.1)', () => {
  it('makes UUIDv7 ids from the Clock and Rng ports, ordered by time', () => {
    const clock = testClock(TEST_EPOCH);
    const rng = seededRng(3);
    const first = newEntityId(clock, rng);
    clock.advance(1);
    const second = newEntityId(clock, rng);
    expect(first).toMatch(UUID);
    expect(first.startsWith('01a13cdb-cc00-7')).toBe(true);
    expect(second > first).toBe(true);
  });

  it('derives the same UUIDv5 from the same parent and name, and another from another name', () => {
    const parent = '0199f2a0-0000-7000-8000-0000000000aa';
    expect(deriveId(parent, 'USD')).toBe(deriveId(parent, 'USD'));
    expect(deriveId(parent, 'USD')).not.toBe(deriveId(parent, 'EUR'));
    expect(deriveId(parent, 'USD').charAt(14)).toBe('5');
  });

  it('makes seat and line ids of 10 base32 characters from the Rng', () => {
    for (let seed = 1; seed <= 50; seed += 1) expect(newShortId(seededRng(seed))).toMatch(SHORT_ID);
  });
});

describe('the sync weight (spec 8.5, S12)', () => {
  it('is 1 plus the item lines times the seats on the bill', () => {
    expect(syncWeight({ items: { lines: [{}, {}] }, owed: { a: 1, b: 1, c: 1 } })).toBe(7);
    expect(syncWeight({ owed: { a: 1 } })).toBe(1);
  });

  it('counts the lines and seats a conversion keeps', () => {
    const fx = {
      items0: [{ claims: { a: 1, b: 1 } }, {}],
      split0: { m: 'equal', in: { seats: ['a', 'b', 'c'] } },
    };
    expect(syncWeight({ owed: { a: 1 }, fx })).toBe(7);
    expect(syncWeight({ items: { lines: [{}] }, owed: { a: 1 }, fx })).toBe(10);
    expect(syncWeight({ fx: { items0: [{ claims: { a: 1, b: 1 } }] } })).toBe(3);
    expect(syncWeight({ owed: { a: 1 }, fx: { items0: 'x', split0: 7 } })).toBe(1);
  });

  it('reads raw input and never throws', () => {
    for (const input of [
      null,
      7,
      'x',
      [],
      { items: null },
      { items: { lines: {} } },
      { owed: 'x' },
    ])
      expect(syncWeight(input)).toBe(1);
  });
});
