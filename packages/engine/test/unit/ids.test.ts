import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { deriveId, newEntityId, newShortId } from '../../src/ids';
import { SHORT_ID, UUID } from '../../src/schemas/common';
import { syncNames, syncWeight } from '../../src/weight';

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

describe('the names of a sync', () => {
  const creates = (s: unknown): unknown => ({ k: 'expense.put', b: 0, s });

  it('are the most that one list of a new bill has', () => {
    const [one, two] = [{ a: 1 }, { a: 1, b: 2 }];
    expect(syncNames(creates({ owed: two, split: { m: 'shares', in: one }, pay: [{}] }))).toBe(2);
    expect(syncNames(creates({ owed: {}, split: { m: 'shares', in: two } }))).toBe(2);
    expect(syncNames(creates({ owed: one, split: { m: 'equal', in: { seats: [1, 2] } } }))).toBe(2);
    expect(syncNames(creates({ owed: one, pay: [{}, {}] }))).toBe(2);
    expect(syncNames(creates({ owed: one, fx: { split0: { m: 'shares', in: two } } }))).toBe(2);
  });

  it('are as many as a group may have for what reads a stored bill, or more when it brings more', () => {
    const many = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`n${i}`, 1]));
    expect(syncNames({ k: 'expense.put', b: 3, s: { owed: { a: 1 } } })).toBe(200);
    expect(syncNames({ k: 'expense.put', b: 3, s: { owed: many } })).toBe(201);
    expect(syncNames({ k: 'expense.delete', b: 0 })).toBe(200);
    for (const k of ['undo', 'version.restore'])
      expect([
        syncNames({ k, ek: 'expense', b: 1, u: 1 }),
        syncNames({ k, ek: 'seat', b: 1, u: 1 }),
      ]).toEqual([200, 0]);
  });

  it('are none for anything else, and raw input never throws', () => {
    for (const op of [
      null,
      7,
      [],
      {},
      { k: 7, ek: null, s: 'x' },
      { k: 'seat.add', s: { name: 'Bo' } },
      { k: 'comment.delete', b: 2 },
      creates(null),
      creates({ owed: 'x', split: 7, pay: {}, fx: [] }),
    ])
      expect(syncNames(op)).toBe(0);
  });
});
