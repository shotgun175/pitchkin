import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { SYNC_LIMITS } from '../../src/api/limits';
import { deriveId, newEntityId, newShortId } from '../../src/ids';
import { SHORT_ID, UUID } from '../../src/schemas/common';
import { MAX_ITEM_LINES } from '../../src/schemas/expense';
import { MAX_STATE_BYTES } from '../../src/schemas/validate';
import { LIMITS, utf8Length } from '../../src/text/normalize';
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

  it('does not look at the amounts of an adjusted split, as queued items keep their weight', () => {
    const split = { m: 'adjust', in: { seats: ['a'], adj: { a: 1, b: 2 } } };
    expect(syncWeight({ items: { lines: [{}] }, split, fx: { split0: split } })).toBe(2);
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
  const many = (n: number): Record<string, number> =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, 1]));
  /** What an op counts beyond the 20 of any op. */
  const beyond = (op: unknown): number => syncNames(op) - 20;

  it('are 20 for any op, whatever it holds, and raw input never throws', () => {
    for (const op of [
      {},
      { k: 7, ek: null, s: 'x', p: 7, create: [] },
      { k: 'seat.add', s: { name: 'Bo' } },
      { k: 'comment.delete', b: 2 },
      { k: 'undo', ek: 'toString', b: 1, u: 1 },
      { k: 'comment.add', ek: 'comment', s: {} },
      creates(null),
      creates({ owed: 'x', split: 7, pay: {}, fx: [], items: 'x', d: 7, notes: {} }),
      creates({ items: { lines: {} }, fx: { items0: 7, split0: { in: 'x' } } }),
    ])
      expect(syncNames(op)).toBe(20);
    for (const op of [null, 7, [], 'x']) expect(syncNames(op)).toBe(0);
  });

  it('are the most that one list of a new bill has', () => {
    const [one, two, seats] = [many(1), many(2), { seats: ['n0'] }];
    expect(beyond(creates({ owed: two, split: { m: 'shares', in: one }, pay: [{}] }))).toBe(2);
    expect(beyond(creates({ owed: {}, split: { m: 'shares', in: two } }))).toBe(2);
    expect(beyond(creates({ owed: one, split: { m: 'equal', in: { seats: [1, 2] } } }))).toBe(2);
    expect(beyond(creates({ owed: one, pay: [{}, {}] }))).toBe(2);
    expect(beyond(creates({ owed: one, fx: { split0: { m: 'shares', in: two } } }))).toBe(2);
    // The amounts of an adjusted split, which hide behind a list of one seat.
    const adjust = { m: 'adjust', in: { ...seats, adj: many(3) } };
    expect(beyond(creates({ owed: one, split: adjust }))).toBe(3);
    expect(beyond(creates({ owed: one, fx: { split0: adjust } }))).toBe(3);
  });

  it('are those of the split that a group gets for its bills', () => {
    const p = { defSplit: { m: 'shares', w: many(7) } };
    expect(beyond({ k: 'group.set', b: 1, p })).toBe(7);
  });

  it('are one more for each item line, those before a conversion too', () => {
    const fx = { items0: [{}] };
    expect(beyond(creates({ owed: many(3), items: { lines: [{}, 7] }, fx }))).toBe(6);
  });

  it('are one more for each 32 bytes of text, all of it together', () => {
    const [half, most] = ['\u{1F600}'.repeat(4), 'x'.repeat(31)];
    expect(beyond(creates({ owed: many(3), d: half, notes: half }))).toBe(4);
    expect(beyond(creates({ d: half, items: { lines: [{ name: half }] } }))).toBe(2);
    expect(beyond(creates({ d: half, fx: { items0: [{ name: half }] } }))).toBe(2);
    expect(beyond({ k: 'comment.add', s: { text: half + half } })).toBe(1);
    expect(beyond({ k: 'comment.add', s: { text: most } })).toBe(0);
    expect(beyond({ k: 'seat.set', b: 1, p: { name: half, hh: half } })).toBe(1);
    expect(beyond({ k: 'group.create', s: { name: half }, create: { seat: { name: half } } })).toBe(
      1,
    );
  });

  it('are no more for a text that is refused for its length than for the longest that is read', () => {
    const says = (text: string): number => beyond({ k: 'comment.add', s: { text } });
    const longest = '\u{FB2C}'.repeat(2 * LIMITS.note * 4);
    expect([says(longest), says(`${longest}x`), says('x'.repeat(200_000))]).toEqual([
      1_500, 1_500, 1_500,
    ]);
  });

  it('are as many as a group may have for what reads a stored bill, or more when it brings more', () => {
    expect(beyond({ k: 'expense.put', b: 3, s: { owed: many(1) } })).toBe(200);
    expect(beyond({ k: 'expense.put', b: 3, s: { owed: many(201) } })).toBe(201);
    expect(beyond({ k: 'expense.delete', b: 0 })).toBe(200);
  });

  it('are more by the longest text there can be for what brings a bill or a comment back', () => {
    for (const k of ['undo', 'version.restore'])
      expect(['expense', 'comment', 'seat', 'group'].map((ek) => beyond({ k, ek }))).toEqual([
        450, 125, 0, 0,
      ]);
  });

  it('are fewer than a request may bring for the largest op of each kind', () => {
    const seats = Array.from({ length: 200 }, (_, i) => `s${String(i).padStart(9, '0')}`);
    const each = Object.fromEntries(seats.map((seat) => [seat, 1]));
    const of = (limit: number, bytes: number): string => '\u{1F600}'.repeat((limit * bytes) / 4);
    const note = of(LIMITS.note, 4);
    const line = { name: 'x'.repeat(200), claims: {} };
    const full = { owed: each, pay: seats, d: of(LIMITS.description, 16), notes: note };
    // A state has 65,536 bytes at most, with everything in it.
    const room = MAX_STATE_BYTES - utf8Length(JSON.stringify({ ...full, items: { lines: [] } }));
    const lines = Array.from({ length: MAX_ITEM_LINES }, () => ({ ...line }));
    const filler = Math.floor(room / MAX_ITEM_LINES) - utf8Length(JSON.stringify(line)) - 1;
    for (const item of lines) item.name += 'x'.repeat(Math.max(0, filler));
    const comment = { on: seats[0], text: of(LIMITS.comment, 4) };
    for (const op of [
      creates({ ...full, items: { lines } }),
      { k: 'expense.put', b: 1, s: { ...full, items: { lines } } },
      // As it was typed, before the phone or the server makes it short: the longest that is not refused.
      creates({ ...full, notes: '\u{FB2C}'.repeat(2 * LIMITS.note * 4) }),
      { k: 'comment.add', s: { ...comment, text: '\u{FB2C}'.repeat(2 * LIMITS.comment * 4) } },
      { k: 'undo', ek: 'expense' },
      { k: 'group.set', b: 1, p: { name: note, defSplit: { m: 'shares', w: each } } },
    ])
      expect(syncNames(op)).toBeLessThanOrEqual(SYNC_LIMITS.seats);
    // Nothing that a state can hold goes past it, even if it were all text and as many names.
    expect(20 + 200 + MAX_ITEM_LINES + MAX_STATE_BYTES / 32).toBeLessThanOrEqual(SYNC_LIMITS.seats);
  });
});
