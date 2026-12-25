import { describe, expect, it, vi } from 'vitest';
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
const { keptGuest, keptText } = await import('../../../src/lib/groups/kept');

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

describe('its text', () => {
  const [kept] = keptGuest([
    kim,
    alex,
    queued(addBill(3, [seat(1), seat(8)], { d: 'Dinner at the lake' }), 3, guest(1)),
    queued(addComment(4, uuid('thing', 3), 'Kim paid the tip'), 4, guest(1)),
  ]);

  it('has a line for each change, with the names and no id', () => {
    const text = keptText(kept!, 'Bo', 'Lakeside trip');
    expect(text.split('\n')).toEqual([
      'Lakeside trip, as Bo:',
      'New person: Kim',
      'New person: Alex',
      'New bill: Dinner at the lake',
      'New comment: Kim paid the tip',
    ]);
    // No id of anything, and no sign that nobody sees, which would go along into a chat.
    expect(text).not.toMatch(/[0-9a-f]{8}-|s0{4}|[\u2066-\u2069]/);
    expect(text).not.toContain(TAG);
  });

  it('says what it can when the name or the group is not known any more', () => {
    expect(keptText(kept!, null, 'Lakeside trip')).toMatch(/^Lakeside trip:\n/);
    expect(keptText(kept!, 'Bo', null)).toMatch(/^A group you were in, as Bo:\n/);
    expect(keptText(kept!, null, null)).toMatch(/^A group you were in:\n/);
  });

  it('never has the secret of a link, nor what it cannot read', () => {
    const odd = [
      queued(createGroup(5), 5, guest(1)),
      queued({ ...addSeat(6, seat(8)), s: null } as never, 6, guest(1)),
    ];
    expect(keptText({ g: G, seat: seat(1), items: odd }, 'Bo', 'Trip')).toBe(
      'Trip, as Bo:\nOne more change\nOne more change',
    );
  });

  it('keeps a comment of several lines on one line', () => {
    const items = [queued(addComment(7, uuid('thing', 1), 'one\ntwo'), 7, guest(1))];
    expect(keptText({ g: G, seat: seat(1), items }, 'Bo', 'Trip').split('\n')).toHaveLength(2);
  });
});
