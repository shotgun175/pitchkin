import { describe, expect, it, vi } from 'vitest';
import type { OutboxReason } from '../../../src/lib/sync';
import {
  addBill,
  addComment,
  addSeat,
  createGroup,
  G,
  G2,
  queued,
  seat,
  TAG,
  uuid,
} from '../sync/helpers/make';

// Node knows no runes, and nothing here changes the language.
vi.hoisted(() => {
  const plain = <T>(value: T): T => value;
  vi.stubGlobal('$state', Object.assign(plain, { raw: plain }));
});
const { countKept, keptGuest, keptText } = await import('../../../src/lib/groups/kept');

const guest = (n: number): { by: { tag: string; account: null; seat: string } } => ({
  by: { tag: TAG, account: null, seat: seat(n) },
});
const kim = queued(addSeat(1, seat(8), { name: 'Kim' }), 1, guest(1));
const alex = queued(addSeat(2, seat(9), { name: 'Alex' }), 2, guest(1));

describe('what a guest left on the phone', () => {
  it('is apart for each group and each name in it, in the order it was made', () => {
    const elsewhere = queued(addSeat(3, seat(8), { g: G2, name: 'Sam' }), 3, guest(1));
    const another = queued(addSeat(4, seat(7), { name: 'Lee' }), 4, guest(2));
    expect(keptGuest([alex, elsewhere, another, kim])).toEqual([
      { g: G, seat: seat(1), items: [kim, alex] },
      { g: G2, seat: seat(1), items: [elsewhere] },
      { g: G, seat: seat(2), items: [another] },
    ]);
  });

  it('is nothing of an account, and nothing of which nobody can say who made it', () => {
    const nobodys = [
      queued(addSeat(5, seat(6)), 5, { ...guest(1), reason: 'identity' }),
      queued(addSeat(6, seat(5)), 6, { by: { tag: TAG, account: null, seat: null } }),
      queued(addSeat(7, seat(4)), 7, { by: { tag: null, account: null, seat: seat(1) } }),
    ];
    expect(keptGuest([queued(addSeat(8, seat(3)), 8), ...nobodys])).toEqual([]);
  });

  it('is there too when the server refused it', () => {
    const refused = queued(addSeat(1, seat(8)), 1, { ...guest(1), reason: 'seat_cap' });
    expect(keptGuest([refused])).toEqual([{ g: G, seat: seat(1), items: [refused] }]);
  });
});

const NAMES = new Map([
  [seat(1), 'Bo'],
  [seat(2), 'Ana'],
  [seat(8), 'Kim'],
]);
const nameOf = (id: string): string | null => NAMES.get(id) ?? null;
const nobody = (): null => null;

describe('its count', () => {
  const countOf = (reason: OutboxReason): ReturnType<typeof countKept> =>
    countKept({ g: G, seat: seat(1), items: [kim, { ...alex, reason }] });

  it.each<OutboxReason>([
    'link_reset',
    'signed_out',
    'removed',
    'claimed',
    'purged',
    'unknown',
    'group_deleted',
    'not_found',
  ])('takes "%s" for one that waits, because it is sent once the group is back', (reason) => {
    expect(countOf(reason)).toEqual({ waiting: 2, refused: 0 });
  });

  it.each<OutboxReason>(['seat_cap', 'name_invalid', 'conflict'])(
    'takes "%s" for one that was refused',
    (reason) => {
      expect(countOf(reason)).toEqual({ waiting: 1, refused: 1 });
    },
  );

  it('is nothing where nothing was left', () => {
    expect(countKept(undefined)).toEqual({ waiting: 0, refused: 0 });
  });
});

describe('its text', () => {
  const [kept] = keptGuest([
    kim,
    alex,
    queued(addBill(3, [seat(1), seat(8)], { d: 'Dinner at the lake' }), 3, guest(1)),
    queued(addComment(4, uuid('thing', 3), 'Kim paid the tip'), 4, guest(1)),
  ]);

  it('has a line for each change, with the names and no id', () => {
    const text = keptText(kept!, nameOf, 'Lakeside trip');
    expect(text.split('\n')).toEqual([
      'Lakeside trip, as Bo:',
      'New person: Kim',
      'New person: Alex',
      'New bill: Dinner at the lake, $10.00, paid by Bo',
      'New comment: Kim paid the tip',
    ]);
    // No id of anything, and no sign that nobody sees, which would go along into a chat.
    expect(text).not.toMatch(/[0-9a-f]{8}-|s0{4}|[\u2066-\u2069]/);
    expect(text).not.toContain(TAG);
  });

  /** The line of one bill, with some of its state changed. */
  const lineOf = (change: object, names = nameOf): string | undefined => {
    const op = addBill(8, [seat(1), seat(2)], { d: 'Lunch', tot: 1_250 });
    const items = [
      queued({ ...op, s: { ...(op as { s: object }).s, ...change } } as never, 8, guest(1)),
    ];
    return keptText({ g: G, seat: seat(1), items }, names, 'Trip').split('\n')[1];
  };

  it('says what somebody needs to type a bill again: the amount, and who paid how much', () => {
    expect(lineOf({})).toBe('New bill: Lunch, $12.50, paid by Bo');
    const pay = [
      { s: seat(1), a: 1_000 },
      { s: seat(2), a: 250 },
    ];
    expect(lineOf({ pay })).toBe('New bill: Lunch, $12.50, paid by Bo $10.00, Ana $2.50');
    // A bill of a later version of the app, and one of somebody who is not known any more.
    expect(lineOf({ later: 1 })).toBe('New bill: Lunch');
    expect(lineOf({ pay }, (id) => (id === seat(1) ? 'Bo' : null))).toBe('New bill: Lunch, $12.50');
  });

  it('says what it can when the name or the group is not known any more', () => {
    expect(keptText(kept!, nobody, 'Lakeside trip')).toMatch(/^Lakeside trip:\n/);
    expect(keptText(kept!, nameOf, null)).toMatch(/^A group you were in, as Bo:\n/);
    expect(keptText(kept!, nobody, null)).toMatch(/^A group you were in:\n/);
  });

  it('never has the secret of a link, nor what it cannot read', () => {
    const odd = [
      queued(createGroup(5), 5, guest(1)),
      queued({ ...addSeat(6, seat(8)), s: null } as never, 6, guest(1)),
    ];
    expect(keptText({ g: G, seat: seat(1), items: odd }, nameOf, 'Trip')).toBe(
      'Trip, as Bo:\nOne more change\nOne more change',
    );
  });

  it('keeps a comment of several lines on one line', () => {
    const items = [queued(addComment(7, uuid('thing', 1), 'one\ntwo'), 7, guest(1))];
    expect(keptText({ g: G, seat: seat(1), items }, nameOf, 'Trip').split('\n')).toHaveLength(2);
  });
});
