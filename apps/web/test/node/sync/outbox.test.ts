import { utf8Length, type PhoneOp } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../../../src/lib/sync/memory-store';
import {
  BATCH_LIMITS,
  dependentsOf,
  dropQueued,
  enqueue,
  nextBatch,
  outboxStatus,
  ownerOf,
  reviewList,
} from '../../../src/lib/sync/outbox';
import type { Identity, OutboxItem } from '../../../src/lib/sync/types';
import {
  addBill,
  addComment,
  addSeat,
  createGroup,
  G,
  G2,
  local,
  member,
  OTHER_TAG,
  queued,
  seat,
  TAG,
  uuid,
} from './helpers/make';

const ANA: Identity = { tag: TAG, account: uuid('account', 1) };
const GUEST: Identity = { tag: TAG, account: null };
const SEATS = new Map([
  [G, seat(1)],
  [G2, seat(1)],
]);
const HOUR = 3_600_000;

/** The places in the queue of some items. */
const places = (items: readonly OutboxItem[]): number[] => items.map(({ n }) => n);

/** The places that go out, and those that are given up, for a phone in both groups. */
function sorted(
  items: OutboxItem[],
  me = ANA,
  seats: ReadonlyMap<string, string> = SEATS,
): { send: number[]; discard: number[] } {
  const { send, discard } = nextBatch(items, me, seats, BATCH_LIMITS);
  return { send: places(send), discard: places(discard) };
}

/** Sends batch after batch, as if everything landed, and gives the places of each. */
function batches(items: OutboxItem[], limits = BATCH_LIMITS): number[][] {
  const sent: number[][] = [];
  let left = items;
  while (left.length > 0) {
    const { send } = nextBatch(left, ANA, SEATS, limits);
    if (send.length === 0) return sent;
    sent.push(places(send));
    left = left.filter((item) => !send.includes(item));
  }
  return sent;
}

describe('putting a change in the queue', () => {
  it('keeps the op as it was made, who made it, its weight and its place', async () => {
    const store = new MemoryStore();
    await store.commit({ groups: [local(G)], meta: { identity: ANA } });
    const op = { ...addBill(1), ep: 4 };
    const first = await enqueue(store, op, TEST_EPOCH);
    expect(first).toEqual({
      id: op.id,
      n: 1,
      g: G,
      op,
      weight: 1,
      by: { tag: TAG, account: uuid('account', 1), seat: seat(1) },
      queuedAt: TEST_EPOCH,
      tries: 0,
      reason: null,
    });
    await store.commit({ outboxPut: [queued(addBill(2), 7)] });
    expect((await enqueue(store, addSeat(3, seat(3)), TEST_EPOCH)).n).toBe(8);
    expect(places(await store.outbox())).toEqual([1, 7, 8]);
  });

  it('changes nothing but the queue', async () => {
    const store = new MemoryStore();
    await store.commit({ groups: [local(G)], meta: { identity: ANA } });
    await enqueue(store, addBill(1), TEST_EPOCH);
    await store.commit({ outboxDel: [uuid('op', 1)] });
    const fresh = new MemoryStore();
    await fresh.commit({ groups: [local(G)], meta: { identity: ANA } });
    expect(store.dump()).toBe(fresh.dump());
  });

  it('knows its maker in a group that is only in the queue, and before the first sync', async () => {
    const store = new MemoryStore();
    await enqueue(store, createGroup(1, G, seat(4)), TEST_EPOCH);
    await enqueue(store, addBill(2), TEST_EPOCH);
    await enqueue(store, addBill(3, undefined, { g: G2 }), TEST_EPOCH);
    expect((await store.outbox()).map(({ by }) => by)).toEqual([
      { tag: null, account: null, seat: seat(4) },
      { tag: null, account: null, seat: seat(4) },
      { tag: null, account: null, seat: null },
    ]);
  });

  // The screen may still show a group that a round just took off the phone, with whoever was on it.
  it.each<[string, Identity | null, PhoneOp]>([
    ['a bill when nobody is on the phone anymore', null, addBill(1)],
    ['a group when nobody is on the phone anymore', null, createGroup(1, G, seat(4))],
    ['a bill of a guest in a group that the phone is not in', GUEST, addBill(1)],
  ])('has no maker for %s, and gives it to nobody who comes', async (_what, identity, op) => {
    const store = new MemoryStore();
    await store.commit({ groups: [local(G2)], meta: { identity, wiped: identity === null } });
    const item = await enqueue(store, op, TEST_EPOCH);
    expect([item.by.tag, item.by.account, item.reason]).toEqual([null, null, 'identity']);
    for (const me of [GUEST, ANA]) {
      await store.commit({ groups: [local(G)], meta: { identity: me } });
      const { mine, nobodys } = await reviewList(store);
      expect([mine, nobodys.ids]).toEqual([[], [op.id]]);
    }
  });

  it('knows an account as the maker, also in a group that the phone is not in', async () => {
    const store = new MemoryStore();
    await store.commit({ meta: { identity: ANA } });
    const { by, reason } = await enqueue(store, addBill(1), TEST_EPOCH);
    expect([by, reason]).toEqual([{ ...ANA, seat: null }, null]);
  });

  it('takes one op once, however often it is given', async () => {
    const store = new MemoryStore();
    const item = await enqueue(store, addBill(1), TEST_EPOCH);
    expect(await enqueue(store, addBill(1), TEST_EPOCH + 5)).toEqual(item);
    expect(await store.outbox()).toEqual([item]);
  });

  it.each<[string, PhoneOp]>([
    ['a new version of a bill', { ...addBill(1), b: 3 } as PhoneOp],
    [
      'a delete',
      { id: uuid('op', 1), g: G, at: 1, k: 'expense.delete', e: uuid('thing', 1), b: 1 },
    ],
    ['settings', { id: uuid('op', 1), g: G, at: 1, k: 'group.set', b: 1, p: { name: 'Club' } }],
    [
      'an undo',
      {
        id: uuid('op', 1),
        g: G,
        at: 1,
        k: 'undo',
        ek: 'expense',
        e: uuid('thing', 1),
        b: 1,
        u: 1,
      },
    ],
    ['a link', { id: uuid('op', 1), g: G, at: 1, k: 'link.set', link: { from: null, to: null } }],
    ['a comment on itself', addComment(1, uuid('thing', 1))],
  ])('refuses %s', async (_name, op) => {
    const store = new MemoryStore();
    await expect(enqueue(store, op, TEST_EPOCH)).rejects.toThrow();
    expect(await store.outbox()).toEqual([]);
  });
});

describe('the next batch', () => {
  it('holds 50 ops at most, in their order', () => {
    const items = Array.from({ length: 60 }, (_, i) => queued(addBill(i + 1), i + 1));
    const [first, second, ...rest] = batches(items);
    expect(first).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(second).toEqual(Array.from({ length: 10 }, (_, i) => i + 51));
    expect(rest).toEqual([]);
  });

  it('holds 5,000 of weight at most, and lets nothing overtake', () => {
    const items = [4_000, 2_000, 500].map((weight, i) => queued(addBill(i + 1), i + 1, { weight }));
    expect(batches(items)).toEqual([[1], [2, 3]]);
    expect(
      batches([4_000, 1_000, 1].map((weight, i) => ({ ...items[i], weight }) as OutboxItem)),
    ).toEqual([[1, 2], [3]]);
  });

  it('holds 2,500 names on bills at most', () => {
    const many = Array.from({ length: 200 }, (_, i) => seat(i + 1));
    const items = Array.from({ length: 50 }, (_, i) => queued(addBill(i + 1, many), i + 1));
    expect(batches(items).map((batch) => batch.length)).toEqual([11, 11, 11, 11, 6]);
    // Names that only pay count as well, as they do for the server.
    const paid = items.map(({ op, n }) => {
      const bill = addBill(n, [seat(1)]) as PhoneOp & { s: { pay: unknown } };
      bill.s.pay = many.map((s) => ({ s, a: 5 }));
      return queued({ ...bill, id: op.id }, n);
    });
    expect(batches(paid).map((batch) => batch.length)).toEqual([11, 11, 11, 11, 6]);
    // A long text counts as names do.
    const notes = '\u{1F600}'.repeat(2_000);
    const told = items.map(({ op, n }) => {
      const bill = addBill(n, [seat(1)]) as PhoneOp & { s: object };
      return queued({ ...bill, id: op.id, s: { ...bill.s, notes } } as PhoneOp, n);
    });
    expect(batches(told).map((batch) => batch.length)).toEqual([9, 9, 9, 9, 9, 5]);
  });

  it('holds 480,000 bytes at most, counted as they are sent', () => {
    // Two bytes for each letter, so three such texts are 480,000 bytes without anything around them.
    const long = '\u{E9}'.repeat(80_000);
    const items = [1, 2, 3].map((n) => queued(addBill(n, undefined, { d: long }), n));
    // No text that the server takes is as long, and the names alone would part these.
    const any = { ...BATCH_LIMITS, seats: Infinity };
    expect(batches(items, any)).toEqual([[1, 2], [3]]);
    const bytes = utf8Length(JSON.stringify(items.slice(0, 2).map(({ op }) => op)));
    expect(batches(items, { ...any, bytes })).toEqual([[1, 2], [3]]);
    expect(batches(items, { ...any, bytes: bytes - 1 })).toEqual([[1], [2], [3]]);
  });

  it('sends what is over a limit by itself, alone', () => {
    const items = [1, 9_000, 1].map((weight, i) => queued(addBill(i + 1), i + 1, { weight }));
    expect(batches(items)).toEqual([[1], [2], [3]]);
  });

  it('changes each thing once, and takes no id twice', () => {
    const op = addBill(1);
    const again = { ...op, id: uuid('op', 2) };
    const elsewhere = { ...addBill(3), id: op.id };
    const items = [queued(op, 1), queued(again, 2), queued(elsewhere, 3), queued(addBill(4), 4)];
    expect(sorted(items).send).toEqual([1, 4]);
  });

  it('leaves out what was refused, and what waits for it, without giving any of it up', () => {
    const items = [
      queued(addSeat(1, seat(3)), 1, { reason: 'seat_cap' }),
      queued(addBill(2, [seat(1), seat(3)]), 2),
      queued(addComment(3, uuid('thing', 2)), 3),
      queued(addBill(4, [seat(1), seat(2)]), 4),
      queued(createGroup(5, G2), 5, { reason: 'invalid' }),
      queued(addSeat(6, seat(6), { g: G2 }), 6),
    ];
    expect(sorted(items)).toEqual({ send: [4], discard: [] });
  });

  it('never sends a bill before a new name it holds, nor anything before its new group', () => {
    const items = [
      queued(createGroup(1, G2), 1),
      queued(addSeat(2, seat(3), { g: G2 }), 2),
      queued(addBill(3, [seat(1), seat(3)], { g: G2 }), 3),
      queued(addComment(4, uuid('thing', 3), 'Thanks', G2), 4),
    ];
    expect(batches(items)).toEqual([[1, 2, 3, 4]]);
    expect(batches(items, { ...BATCH_LIMITS, ops: 1 })).toEqual([[1], [2], [3], [4]]);
    // A payer who is no part of the split is on the bill too.
    const paid = addBill(3, [seat(1)], { g: G2 }) as PhoneOp & { s: { pay: unknown } };
    paid.s.pay = [{ s: seat(3), a: 1_000 }];
    const late = [queued(paid, 1), queued(addSeat(2, seat(3), { g: G2 }), 2)];
    expect(sorted(late).send).toEqual([2]);
  });
});

describe('whose items go out', () => {
  const [a, b] = [uuid('account', 1), uuid('account', 2)];
  const of = (by: OutboxItem['by'], over: Partial<OutboxItem> = {}): OutboxItem[] => [
    queued(addBill(1), 1, { by, ...over }),
  ];
  const guest = { tag: TAG, account: null, seat: seat(1) };
  type Sorted = { send: number[]; discard: number[] };
  const SEND: Sorted = { send: [1], discard: [] };
  const DISCARD: Sorted = { send: [], discard: [1] };
  const WAIT: Sorted = { send: [], discard: [] };
  const none = new Map<string, string>();

  it.each<[string, OutboxItem['by'], Identity, ReadonlyMap<string, string>, Sorted]>([
    ['an account, itself', { ...guest, account: a }, ANA, SEATS, SEND],
    [
      'an account, itself on another device and under another name',
      { tag: OTHER_TAG, account: a, seat: seat(9) },
      ANA,
      SEATS,
      SEND,
    ],
    ['an account, itself, in a group not loaded yet', { ...guest, account: a }, ANA, none, SEND],
    [
      'an account, another account',
      { ...guest, account: a },
      { tag: OTHER_TAG, account: b },
      SEATS,
      DISCARD,
    ],
    [
      'an account, a guest on another device',
      { ...guest, tag: OTHER_TAG, account: a },
      GUEST,
      SEATS,
      DISCARD,
    ],
    // An older ledger took the account off the device again.
    ['an account, a guest on the same device', { ...guest, account: a }, GUEST, SEATS, WAIT],
    ['a guest, itself', guest, GUEST, SEATS, SEND],
    ['a guest, itself after signing in', guest, ANA, SEATS, SEND],
    [
      'a guest, back under the same name on a new device',
      { ...guest, tag: OTHER_TAG },
      GUEST,
      SEATS,
      SEND,
    ],
    ['a guest, another name on the same device', guest, GUEST, new Map([[G, seat(2)]]), DISCARD],
    [
      'a guest, another name on another device',
      { ...guest, tag: OTHER_TAG },
      GUEST,
      new Map([[G, seat(2)]]),
      DISCARD,
    ],
    [
      'a guest, an account under the same name on another device',
      { ...guest, tag: OTHER_TAG },
      ANA,
      SEATS,
      DISCARD,
    ],
    ['a guest, itself, outside the group', guest, GUEST, none, WAIT],
    [
      'a guest, a guest on a new device, outside the group',
      { ...guest, tag: OTHER_TAG },
      GUEST,
      none,
      WAIT,
    ],
    ['a guest, itself signed in, outside the group', guest, ANA, none, WAIT],
    [
      'a guest, an account on another device, outside the group',
      { ...guest, tag: OTHER_TAG },
      ANA,
      none,
      DISCARD,
    ],
    ['nobody yet, the first who comes', { tag: null, account: null, seat: null }, ANA, SEATS, SEND],
  ])('made by %s', (_name, by, me, seats, expected) => {
    expect(sorted(of(by), me, seats)).toEqual(expected);
  });

  it('gives up what somebody else made also when it was refused', () => {
    const items = of({ ...guest, account: b }, { reason: 'seat_cap' });
    expect(sorted(items)).toEqual(DISCARD);
  });

  it('keeps for good, and never sends, what a wipe left without an owner', () => {
    const items = of({ tag: null, account: null, seat: null }, { reason: 'identity' });
    expect(sorted(items)).toEqual(WAIT);
    expect(sorted(items, GUEST)).toEqual(WAIT);
    expect(ownerOf(items[0] as OutboxItem, ANA, SEATS)).toBe('unknown');
  });

  it('knows by the device what a guest made in a group whose name it did not have yet', () => {
    expect(sorted(of({ ...guest, seat: null }), GUEST)).toEqual(SEND);
    expect(sorted(of({ tag: OTHER_TAG, account: null, seat: null }), GUEST)).toEqual(DISCARD);
  });

  it('sends the group of a guest, so that the server says no and the person sees it', () => {
    const making = (tag: string): OutboxItem[] => [
      queued(createGroup(1), 1, { by: { ...guest, tag } }),
    ];
    expect(sorted(making(TAG), GUEST, none)).toEqual(SEND);
    expect(sorted(making(OTHER_TAG), GUEST, none)).toEqual(WAIT);
  });

  it('cannot say whose a guest\u{2019}s change without a name in the group is once somebody signed in', () => {
    const [group] = [queued(createGroup(1), 1, { by: guest })];
    expect(sorted([group], ANA, none)).toEqual(WAIT);
    expect(sorted(of({ ...guest, seat: null }), ANA)).toEqual(WAIT);
  });
});

describe('taking a change back', () => {
  /** A store with items in its queue. */
  async function holding(ops: PhoneOp[]): Promise<MemoryStore> {
    const store = new MemoryStore();
    await store.commit({ outboxPut: ops.map((op, i) => queued(op, i + 1)) });
    return store;
  }

  it('takes a new group with its person and its bill', async () => {
    const store = await holding([
      createGroup(1),
      addSeat(2, seat(3)),
      addBill(3, [seat(1), seat(3)]),
      addBill(4, undefined, { g: G2 }),
    ]);
    expect(await dropQueued(store, uuid('op', 1))).toEqual({ dropped: 3, mayHaveLanded: [] });
    expect(places(await store.outbox())).toEqual([4]);
  });

  it('takes a new person with the bill that names them, its comment, and nothing else', async () => {
    const store = await holding([
      addSeat(1, seat(3)),
      addSeat(2, seat(4)),
      addBill(3, [seat(1), seat(3)]),
      addBill(4, [seat(1), seat(4)]),
      addComment(5, uuid('thing', 3)),
      addComment(6, uuid('thing', 4)),
      addBill(7, [seat(1), seat(3)], { g: G2 }),
    ]);
    const gone = dependentsOf(await store.outbox(), uuid('op', 1)).map(({ n }) => n);
    expect(gone).toEqual([3, 5]);
    expect(dependentsOf(await store.outbox(), uuid('op', 9))).toEqual([]);
    expect(await dropQueued(store, uuid('op', 1))).toEqual({ dropped: 3, mayHaveLanded: [] });
    expect(places(await store.outbox())).toEqual([2, 4, 6, 7]);
  });

  it('goes on from one to the next, in whatever order they lie', async () => {
    // A comment that lies before its bill, and that before the person it names.
    const items = [
      queued(addComment(1, uuid('thing', 2)), 1, { tries: 1 }),
      queued(addBill(2, [seat(1), seat(3)]), 2),
      queued(addSeat(3, seat(3)), 3, { tries: 2 }),
      queued(addBill(4), 4, { tries: 1 }),
    ];
    const store = new MemoryStore();
    await store.commit({ outboxPut: items });
    expect(await dropQueued(store, uuid('op', 3))).toEqual({
      dropped: 3,
      mayHaveLanded: [uuid('op', 3), uuid('op', 1)],
    });
    expect(places(await store.outbox())).toEqual([4]);
  });

  it('takes nothing for an id that is not there', async () => {
    const store = await holding([addBill(1)]);
    expect(await dropQueued(store, uuid('op', 9))).toEqual({ dropped: 0, mayHaveLanded: [] });
    expect(await store.outbox()).toHaveLength(1);
  });
});

describe('what the queue looks like', () => {
  const now = TEST_EPOCH;
  const item = (n: number, age: number, over: Partial<OutboxItem> = {}): OutboxItem =>
    queued(addBill(n), n, { queuedAt: now - age, ...over });

  it('counts what waits and what was refused', () => {
    const items = [item(1, HOUR), item(2, 2 * HOUR), item(3, 90 * HOUR, { reason: 'invalid' })];
    expect(outboxStatus(items, now)).toEqual({
      waiting: 2,
      blocked: 1,
      oldest: now - 2 * HOUR,
      over24h: false,
    });
    expect(outboxStatus([], now)).toEqual({
      waiting: 0,
      blocked: 0,
      oldest: null,
      over24h: false,
    });
  });

  it('is late after 24 hours', () => {
    expect(outboxStatus([item(1, 24 * HOUR - 60_000)], now).over24h).toBe(false);
    expect(outboxStatus([item(1, 24 * HOUR)], now).over24h).toBe(true);
  });
});

describe('the seat of an account in the queue', () => {
  it('is the one it has in the group', async () => {
    const store = new MemoryStore();
    const own = local(G, { member: member(G, { seat: seat(7) }) });
    await store.commit({ groups: [own], meta: { identity: ANA } });
    expect((await enqueue(store, addBill(1), 1)).by.seat).toBe(seat(7));
  });
});

describe('the list of what was refused', () => {
  const guest = { tag: TAG, account: null, seat: seat(1) };
  const nobody = { tag: null, account: null, seat: null };
  const NONE = { count: 0, oldest: null };

  /** The list of a store with these items, for whoever is here. */
  async function listed(me: Identity | null, items: OutboxItem[]): ReturnType<typeof reviewList> {
    const store = new MemoryStore();
    await store.commit({
      meta: { identity: me },
      groups: [local(G, { member: member(G, { seat: seat(1) }) })],
      outboxPut: items,
    });
    return reviewList(store);
  }

  it('holds only what the person who is here made', async () => {
    const other = { tag: OTHER_TAG, account: uuid('account', 2), seat: seat(2) };
    const items = [
      queued(addBill(1), 1, { reason: 'seat_cap' }),
      queued(addBill(2), 2),
      queued(addBill(3), 3, { by: other, reason: 'seat_cap' }),
      queued(addBill(4, undefined, { g: G2 }), 4, { by: guest, reason: 'claimed' }),
      queued(addBill(5), 5, { by: { ...guest, seat: seat(2) }, reason: 'removed' }),
    ];
    const { mine } = await listed(ANA, items);
    expect(places(mine)).toEqual([1, 2]);
    expect(mine[0]).toEqual(items[0]);
  });

  it('says of what nobody can be asked about how much it is and since when, and no word of it', async () => {
    const lost = { by: nobody, reason: 'identity' } as const;
    const items = [
      queued(addBill(1, undefined, { d: 'SENTINEL' }), 1, { ...lost, queuedAt: 9 * HOUR }),
      queued(addBill(2, undefined, { d: 'SENTINEL' }), 2, { ...lost, queuedAt: 7 * HOUR }),
    ];
    const list = await listed(ANA, items);
    expect(list).toEqual({
      mine: [],
      nobodys: { count: 2, oldest: 7 * HOUR, ids: [uuid('op', 1), uuid('op', 2)] },
      signedOut: NONE,
    });
    expect((await listed(ANA, [])).nobodys).toEqual({ count: 0, oldest: null, ids: [] });
  });

  it('counts what another guest typed as long as nobody can say whose it is', async () => {
    const items = [queued(addBill(1, undefined, { g: G2 }), 1, { by: guest, queuedAt: HOUR })];
    const list = {
      mine: [],
      nobodys: { count: 1, oldest: HOUR, ids: [uuid('op', 1)] },
      signedOut: NONE,
    };
    expect(await listed({ tag: OTHER_TAG, account: null }, items)).toEqual(list);
    expect(await listed({ tag: OTHER_TAG, account: uuid('account', 2) }, items)).toEqual({
      mine: [],
      nobodys: { count: 0, oldest: null, ids: [] },
      signedOut: NONE,
    });
  });

  it('has only what nobody was asked about yet when nobody is signed in', async () => {
    const items = [queued(addBill(1), 1), queued(addBill(2), 2, { by: nobody })];
    expect(places((await listed(null, items)).mine)).toEqual([2]);
  });

  it('says how much waits for a sign-in, and since when, once a session has ended', async () => {
    const lost = { by: nobody, reason: 'identity' } as const;
    const items = [
      queued(addBill(1, undefined, { d: 'SENTINEL' }), 1, { queuedAt: 9 * HOUR }),
      queued(addBill(2, undefined, { d: 'SENTINEL' }), 2, { by: guest, queuedAt: 7 * HOUR }),
      // Refused before: that is told, and why, once its person is back.
      queued(addBill(3), 3, { queuedAt: 8 * HOUR, reason: 'seat_cap' }),
      queued(addBill(4), 4, { ...lost, queuedAt: 5 * HOUR }),
    ];
    const list = await listed(null, items);
    // Each of them stands in one place, and what may be taken out is only what nobody owns.
    expect(list).toEqual({
      mine: [],
      nobodys: { count: 1, oldest: 5 * HOUR, ids: [uuid('op', 4)] },
      signedOut: { count: 3, oldest: 7 * HOUR },
    });
    expect(JSON.stringify(list)).not.toContain('SENTINEL');
    // With the person back it is theirs, and what a guest made under the same name.
    const back = await listed(ANA, items);
    expect([places(back.mine), back.signedOut]).toEqual([[1, 2, 3], NONE]);
  });

  it('does not show what another guest left to one who starts a group of their own', async () => {
    const me = { tag: TAG, account: null };
    const items = [
      queued(addBill(1, undefined, { g: G2 }), 1, { by: { ...me, seat: seat(3) } }),
      queued(createGroup(2, uuid('group', 5)), 2, { by: { ...me, seat: seat(9) } }),
    ];
    const { mine, nobodys } = await listed(me, items);
    expect([places(mine), nobodys.ids]).toEqual([[2], [uuid('op', 1)]]);
  });
});
