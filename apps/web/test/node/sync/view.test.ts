import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../../../src/lib/sync/memory-store';
import { viewGroup, viewGroups } from '../../../src/lib/sync/view';
import {
  addBill,
  addComment,
  addSeat,
  bill,
  createGroup,
  G,
  G2,
  OTHER_TAG,
  queued,
  seat,
  TAG,
  uuid,
} from './helpers/make';
import { ANA, Killed, type Phone, type, world } from './helpers/phone';
import type { LedgerServer } from './helpers/server';

/** A synced phone in a group where Ana lent Bruno 5.00. */
async function synced(): Promise<{ server: LedgerServer; phone: Phone }> {
  const { server, phone } = world();
  server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
  await phone.client.sync();
  return { server, phone };
}

describe('a group with a queue laid over it', () => {
  it('shows a waiting bill, and counts it', async () => {
    const { phone } = await synced();
    await type(phone, addBill(1, undefined, { tot: 300 }));
    const view = await viewGroup(phone.memory, G);
    expect(view).toMatchObject({
      id: G,
      loading: false,
      epoch: 1,
      rev: 1,
      group: { name: 'Book club' },
    });
    expect(view).not.toHaveProperty('pending');
    expect(view?.entities.find(({ id }) => id === uuid('thing', 1))).toMatchObject({
      g: G,
      kind: 'expense',
      state: { tot: 300 },
      deleted: false,
      pending: true,
      item: uuid('op', 1),
    });
    const held = view?.entities.find(({ id }) => id === uuid('thing', 9));
    expect(Object.keys(held ?? {})).not.toContain('item');
    expect(view?.balances).toEqual({ USD: { [seat(1)]: 650, [seat(2)]: -650 } });
  });

  it('leaves out of the balances what is too much to add up', async () => {
    const { phone } = await synced();
    const huge = Number.MAX_SAFE_INTEGER;
    const balance = async (): Promise<number | undefined> =>
      (await viewGroup(phone.memory, G))?.balances['USD']?.[seat(1)];
    await type(phone, ...[1, 2, 3].map((n) => addBill(n, undefined, { tot: huge })));
    const before = (await balance()) as number;
    expect(Number.isSafeInteger(before)).toBe(true);
    // What comes after it counts all the same.
    await type(phone, addBill(4, undefined, { tot: 200 }));
    expect(await balance()).toBe(before + 100);
    expect((await viewGroup(phone.memory, G))?.entities.filter(({ item }) => item)).toHaveLength(4);
  });

  it('shows a refused bill with its reason, and does not count it', async () => {
    const { phone } = await synced();
    await phone.memory.commit({ outboxPut: [queued(addBill(1), 1, { reason: 'seat_cap' })] });
    const view = await viewGroup(phone.memory, G);
    const row = view?.entities.find(({ id }) => id === uuid('thing', 1));
    expect(row).toMatchObject({ reason: 'seat_cap', item: uuid('op', 1) });
    expect(row).not.toHaveProperty('pending');
    expect(view?.balances).toEqual({ USD: { [seat(1)]: 500, [seat(2)]: -500 } });
  });

  it('never puts a queued row over one the server holds', async () => {
    const { phone } = await synced();
    await phone.memory.commit({
      outboxPut: [
        queued(addBill(9, undefined, { tot: 10 }), 1, { reason: 'id_taken' }),
        queued(addSeat(2, seat(2), { name: 'Nobody' }), 2),
      ],
    });
    const view = await viewGroup(phone.memory, G);
    expect(view?.entities).toHaveLength(1);
    expect(view?.entities[0]).toMatchObject({ state: { tot: 1_000 } });
    expect(view?.seats.map(({ name }) => name)).toEqual(['Ana', 'Bruno']);
    expect(view?.balances).toEqual({ USD: { [seat(1)]: 500, [seat(2)]: -500 } });
  });

  it('does not show what somebody else left in the queue', async () => {
    const { phone } = await synced();
    const by = { tag: OTHER_TAG, account: uuid('account', 2), seat: seat(2) };
    await phone.memory.commit({
      outboxPut: [queued(addBill(1), 1, { by }), queued(createGroup(2, G2), 2, { by })],
    });
    expect((await viewGroup(phone.memory, G))?.entities).toHaveLength(1);
    expect(await viewGroup(phone.memory, G2)).toBeNull();
    expect(await viewGroups(phone.memory)).toHaveLength(1);
  });
});

describe('a group that is only in the queue', () => {
  it('is whole: its name, its people and its bill, all marked', async () => {
    const store = new MemoryStore();
    await store.commit({
      meta: { identity: ANA },
      outboxPut: [
        queued(createGroup(1), 1),
        queued(addSeat(2, seat(3), { name: 'Chandra' }), 2),
        queued(addBill(3, [seat(1), seat(3)]), 3),
        queued(addComment(4, uuid('thing', 3)), 4),
      ],
    });
    const view = await viewGroup(store, G);
    expect(view).toEqual({
      id: G,
      member: {
        g: G,
        seat: seat(1),
        via: 'account',
        kind: 'group',
        name: 'Book club',
        head_seq: 0,
        rev: 0,
        epoch: 0,
        balances: {},
        link_secret: 'L'.repeat(22),
        link_epoch: 0,
        deleted_at: null,
        purge_after: null,
      },
      group: { name: 'Book club', t: 'trip', cur: 'USD', simp: 0 },
      loading: false,
      epoch: null,
      rev: null,
      pending: true,
      item: uuid('op', 1),
      seats: [
        expect.objectContaining({ id: seat(1), name: 'Bruno', pending: true, item: uuid('op', 1) }),
        expect.objectContaining({
          id: seat(3),
          name: 'Chandra',
          pending: true,
          item: uuid('op', 2),
        }),
      ],
      entities: [
        expect.objectContaining({ id: uuid('thing', 3), kind: 'expense', pending: true }),
        expect.objectContaining({ id: uuid('thing', 4), kind: 'comment', pending: true }),
      ],
      balances: { USD: { [seat(1)]: 500, [seat(3)]: -500 } },
    });
    expect(await viewGroups(store)).toEqual([view]);
  });

  it('shows on a phone that never synced', async () => {
    const { phone } = world();
    await type(phone, createGroup(1, G2), addBill(2, [seat(1)], { g: G2 }));
    expect(await viewGroup(phone.memory, G2)).toMatchObject({ pending: true, entities: [{}] });
  });

  it('is not shown when it is nobody\u{2019}s: whoever is here may not have typed it', async () => {
    const store = new MemoryStore();
    const nobody = { by: { tag: null, account: null, seat: seat(1) }, reason: 'identity' as const };
    await store.commit({
      meta: { identity: ANA },
      outboxPut: [queued(createGroup(1), 1, nobody)],
    });
    expect(await viewGroup(store, G)).toBeNull();
    expect(await viewGroups(store)).toEqual([]);
    expect(await store.outbox()).toHaveLength(1);
  });

  it('is not shown to a guest on a phone where another guest typed it', async () => {
    const store = new MemoryStore();
    const guest = { tag: TAG, account: null };
    const by = { ...guest, seat: seat(1) };
    await store.commit({
      meta: { identity: { tag: OTHER_TAG, account: null } },
      outboxPut: [queued(createGroup(1), 1, { by })],
    });
    expect(await viewGroups(store)).toEqual([]);
    expect(await viewGroup(store, G)).toBeNull();
    await store.commit({ meta: { identity: guest } });
    expect(await viewGroups(store)).toHaveLength(1);
    // Whoever signs in on that phone may be somebody else.
    await store.commit({ meta: { identity: ANA } });
    expect(await viewGroups(store)).toEqual([]);
  });

  it('is not shown to anybody once nobody is signed in', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, createGroup(1, G2));
    phone.session = null;
    await phone.client.sync();
    expect(await phone.memory.outbox()).toHaveLength(1);
    expect(await viewGroups(phone.memory)).toEqual([]);
  });

  it('is not shown on a signed-out phone when nobody can say whose it is', async () => {
    const store = new MemoryStore();
    const by = { tag: null, account: null, seat: null };
    await store.commit({
      outboxPut: [queued(createGroup(1, G2), 1, { by, reason: 'identity' })],
    });
    expect(await viewGroups(store)).toEqual([]);
    expect(await viewGroup(store, G2)).toBeNull();
  });

  it('shows why it was refused', async () => {
    const store = new MemoryStore();
    await store.commit({
      meta: { identity: ANA },
      outboxPut: [queued(createGroup(1), 1, { reason: 'forbidden' })],
    });
    expect(await viewGroup(store, G)).toMatchObject({ reason: 'forbidden', item: uuid('op', 1) });
    expect(await viewGroup(store, G)).not.toHaveProperty('pending');
  });

  it('is nothing when nobody has it', async () => {
    const { phone } = await synced();
    expect(await viewGroup(phone.memory, G2)).toBeNull();
  });
});

describe('a group while it loads', () => {
  it('has the old epoch, then none, then the new one, and the balances of the server', async () => {
    const { server, phone } = world();
    server.limits.boot = 1;
    for (const n of [1, 2])
      server.putBill(G, uuid('thing', n), bill(uuid('thing', n), [seat(1), seat(2)]));
    const copy = server.copy();
    server.putBill(G, uuid('thing', 3), bill(uuid('thing', 3), [seat(1), seat(2)]));
    await phone.client.sync();
    server.restore(copy);

    const seen: unknown[] = [];
    const { memory } = phone;
    phone.requests.length = 0;
    const look = async (): Promise<void> => {
      const view = await viewGroup(memory, G);
      seen.push([view?.loading, view?.epoch, view?.member.epoch, view?.balances['USD']?.[seat(1)]]);
    };
    for (let stop = 1; stop <= 4; stop += 1) {
      // Each round first stores what the sync itself brought, and
      // the second also counts the bill as sent before.
      phone.commitsLeft = [1, 3, 2, 2][stop - 1] as number;
      await phone.client.sync().catch((error: unknown) => {
        if (!(error instanceof Killed)) throw error;
      });
      phone.start();
      await look();
      if (stop === 1) await type(phone, addBill(8, undefined, { tot: 200 }));
    }
    await phone.client.sync();
    await look();
    expect(seen).toEqual([
      [true, 1, 2, 1_000],
      [true, null, 2, 1_100],
      [true, null, 2, 1_100],
      [false, 2, 2, 1_100],
      [false, 2, 2, 1_100],
    ]);
  });

  it('has the revision of its rows, not the one the server is at already', async () => {
    const { server, phone } = await synced();
    server.write(G, {
      id: uuid('op', 70),
      kind: 'group.set',
      entityKind: 'group',
      entityId: G,
      state: { name: 'Tennis', t: 'trip', cur: 'USD', simp: 0 },
      patch: { name: 'Tennis' },
    });
    server.limits.rows = 0;
    phone.commitsLeft = 1;
    await expect(phone.client.sync()).rejects.toThrow(Killed);
    expect(await viewGroup(phone.memory, G)).toMatchObject({ rev: 1, member: { rev: 2 } });
  });
});
