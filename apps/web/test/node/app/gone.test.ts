import type { GoneReason } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { goneAfter, type Left } from '../../../src/lib/app/gone';
import type { GoneGroup } from '../../../src/lib/db/settings';
import type { Identity } from '../../../src/lib/sync';
import { addBill, createGroup, G, G2, queued, TAG, uuid } from '../sync/helpers/make';

const DAY = 86_400_000;
const A: Identity = { tag: TAG, account: uuid('account', 1) };
const B: Identity = { tag: 'tag-of-phone-two', account: uuid('account', 2) };
const GUEST: Identity = { tag: TAG, account: null };

/** A list entry. */
const entry = (id: string, over: Partial<GoneGroup> = {}): GoneGroup => ({
  id,
  name: 'Trip',
  why: 'removed',
  at: TEST_EPOCH,
  ...over,
});
/** What the list is after a round in which nothing happened, but for what is given. */
const after = (o: Partial<Left>): { goneGroups: GoneGroup[]; goneOf: Identity | null } =>
  goneAfter({
    list: [],
    owner: A,
    before: { identity: A, names: new Map() },
    me: A,
    gone: new Map(),
    here: new Set(),
    items: [],
    now: TEST_EPOCH,
    ...o,
  });

describe('the list of groups that left', () => {
  it('takes in a group with its name and why it left', () => {
    const before = {
      identity: A,
      names: new Map([
        [G, 'Trip'],
        [G2, 'Flat'],
      ]),
    };
    const gone = new Map<string, GoneReason>([[G, 'link_reset']]);
    expect(after({ before, gone, here: new Set([G2]) })).toEqual({
      goneGroups: [entry(G, { why: 'link_reset' })],
      goneOf: A,
    });
  });

  it('takes in a group that went without a word, as with a change that found it gone', () => {
    const before = { identity: A, names: new Map([[G, 'Trip']]) };
    expect(after({ before }).goneGroups).toEqual([entry(G, { why: 'unknown' })]);
    // What was known of it stays.
    expect(after({ before, list: [entry(G)] }).goneGroups[0]?.why).toBe('removed');
  });

  it('forgets a group that is back', () => {
    expect(after({ list: [entry(G), entry(G2)], here: new Set([G]) }).goneGroups).toEqual([
      entry(G2),
    ]);
  });

  it('has no names once nobody can say who is here, and only groups with kept changes', () => {
    const list = [entry(G), entry(G2)];
    const items = [queued(addBill(1), 1)];
    const names = new Map([[uuid('group', 3), 'Secret']]);
    for (const me of [null, { ...A, account: null }])
      expect(after({ list, items, me, before: { identity: A, names } })).toEqual({
        goneGroups: [entry(G, { name: null })],
        goneOf: me,
      });
  });

  it('has nothing of the last person when somebody else comes, also while their changes are here', () => {
    const list = [entry(G), entry(G2, { name: null })];
    const items = [queued(addBill(1), 1), queued(addBill(2, undefined, { g: G2 }), 2)];
    const before = { identity: null, names: new Map<string, string>() };
    for (const owner of [A, null])
      expect(after({ list, items, owner, me: B, before }).goneGroups).toEqual([]);
    // Whoever made them comes back.
    expect(after({ list, items, owner: null, me: A, before }).goneGroups).toHaveLength(2);
  });

  it('drops a group without a name once nothing of it is kept', () => {
    const list = [entry(G, { name: null }), entry(G2)];
    expect(after({ list }).goneGroups).toEqual([entry(G2)]);
  });

  it('is of whoever it was stored for, also when the app was stopped before it was emptied', () => {
    const before = { identity: B, names: new Map() };
    expect(after({ list: [entry(G)], owner: A, before, me: B }).goneGroups).toEqual([]);
  });

  it('stays with a guest who signs in on the same device', () => {
    const before = { identity: GUEST, names: new Map([[G2, 'Flat']]) };
    const list = [entry(G)];
    const { goneGroups } = after({ list, owner: GUEST, before, me: A });
    expect(goneGroups.map(({ name }) => name)).toEqual(['Trip', 'Flat']);
  });

  it('has an entry for every group with kept changes once nobody is here', () => {
    const items = [
      queued(addBill(1), 1),
      queued(addBill(2), 2),
      queued(createGroup(3, G2), 3),
      queued(addBill(4, undefined, { g: uuid('group', 4) }), 4, { reason: 'link_reset' }),
      queued(addBill(5, undefined, { g: uuid('group', 5) }), 5, { reason: 'identity' }),
    ];
    expect(after({ me: null, items }).goneGroups).toEqual([
      entry(G, { name: null, why: 'unknown' }),
      entry(G2, { name: null, why: 'unknown' }),
      entry(uuid('group', 4), { name: null, why: 'link_reset' }),
    ]);
  });

  it('has none for a group that waits to be made by the one who is here', () => {
    expect(after({ items: [queued(createGroup(1), 1)] }).goneGroups).toEqual([]);
  });

  it('keeps the newest 20 for 30 days, and any with kept changes for as long as they are kept', () => {
    const many = Array.from({ length: 25 }, (_, n) =>
      entry(uuid('group', n + 10), { at: TEST_EPOCH - n }),
    );
    const old = entry(G, { at: TEST_EPOCH - 31 * DAY });
    const items = [queued(addBill(1), 1)];
    const kept = after({ list: [...many, old], items }).goneGroups;
    expect(kept).toHaveLength(21);
    expect(kept.at(-1)).toEqual(old);
    expect(after({ list: [old] }).goneGroups).toEqual([]);
    expect(after({ list: [{ ...old, at: TEST_EPOCH - 30 * DAY + 1 }] }).goneGroups).toHaveLength(1);
  });
});
