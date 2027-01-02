import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type PitchkinDb } from '../../../src/lib/db/schema';
import { SettingsStore, SignupStore } from '../../../src/lib/db/settings';
import { DexieStore } from '../../../src/lib/db/store';
import { viewGroup } from '../../../src/lib/sync';
import { EMPTY_META, type Commit, type LocalStore } from '../../../src/lib/sync/types';
import {
  addBill,
  addSeat,
  entity,
  G,
  G2,
  local,
  queued,
  seat,
  seatView,
  uuid,
} from '../../node/sync/helpers/make';
import { storeContract } from '../../node/sync/store-contract';
import { V1 } from '../fixtures/db-v1';
import { deleteDatabase, newName } from './names';

const open = new Set<PitchkinDb>();
/** Opens a database that is closed when the test is over. */
function connect(name = newName()): PitchkinDb {
  const db = openDb({ name });
  open.add(db);
  return db;
}
afterEach(async () => {
  for (const db of open) db.close();
  await Promise.all([...new Set([...open].map(({ name }) => name))].map(deleteDatabase));
  open.clear();
});

storeContract(() => {
  let db = connect();
  return Promise.resolve({
    store: new DexieStore(db),
    reopen: () => {
      // The contract reads the first store once more, which then opens again.
      db.close({ disableAutoOpen: false });
      db = connect(db.name);
      return Promise.resolve(new DexieStore(db));
    },
  });
});

describe('the names of a group', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('are written only where they changed', async () => {
    const store = new DexieStore(connect());
    const rows = Array.from({ length: 150 }, (_, n) => seatView(seat(n)));
    await store.commit({ seats: [{ g: G, rows }] });
    const writes = (['put', 'add', 'delete'] as const).map((what) =>
      vi.spyOn(IDBObjectStore.prototype, what),
    );
    const count = (): number[] => writes.map(({ mock }) => mock.calls.length);
    await store.commit({ seats: [{ g: G, rows }] });
    expect(count()).toEqual([0, 0, 0]);
    // One is new, one has another name, and one is gone.
    const next = [
      seatView(seat(0), { name: 'Dario' }),
      ...rows.slice(2),
      seatView(seat(150), { name: 'Cleo' }),
    ];
    await store.commit({ seats: [{ g: G, rows: next }] });
    expect(count()).toEqual([2, 0, 1]);
    expect(await store.seats(G)).toEqual(next);
  });
});

type Begin = IDBDatabase['transaction'];
/** Stands in the way of every transaction that begins; null lets them through. */
let between: ((begin: Begin, ...given: Parameters<Begin>) => IDBTransaction) | null = null;
// Dexie takes the function when it opens a database, so it has to be in place before that.
const real = IDBDatabase.prototype.transaction;
beforeAll(() => {
  IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: Parameters<Begin>) {
    const begin = real.bind(this);
    return between === null ? begin(...given) : between(begin, ...given);
  };
});
afterAll(() => {
  IDBDatabase.prototype.transaction = real;
});
beforeEach(() => {
  between = null;
});

describe('the store in IndexedDB', () => {
  it('lets the browser put a change on the disk before it says that it is done', async () => {
    const store = new DexieStore(connect());
    await store.meta();
    const asked: unknown[] = [];
    between = (begin, ...given) => {
      asked.push([given[1], given[2]?.durability]);
      return begin(...given);
    };
    await store.commit({ meta: { nextAt: 1 } });
    expect(asked).toEqual([['readwrite', 'strict']]);
  });

  it('keeps the settings and a sign-up through both wipes', async () => {
    const db = connect();
    const [store, settings, signup] = [
      new DexieStore(db),
      new SettingsStore(db),
      new SignupStore(db),
    ];
    await settings.set({ theme: 'dark' });
    await signup.put(V1.signup as never);
    for (const wipe of ['keepOutbox', 'all'] as const) {
      await store.commit({ wipe });
      expect((await settings.all()).theme).toBe('dark');
      expect(await signup.get(TEST_EPOCH)).toEqual(V1.signup);
    }
  });

  it('empties every table of the port, the events too', async () => {
    const db = connect();
    const store = new DexieStore(db);
    const fill: Commit = {
      groups: [local(G)],
      seats: [{ g: G, rows: [seatView(seat(1))] }],
      entities: [entity(uuid('thing', 1))],
      ops: [V1.op],
      events: [V1.event],
      outboxPut: [queued(addBill(1), 1)],
      meta: { nextAt: 5 },
    };
    const count = (): Promise<number[]> =>
      Promise.all(
        [db.meta, db.groups, db.seats, db.entities, db.ops, db.events, db.outbox].map((table) =>
          table.count(),
        ),
      );
    await store.commit(fill);
    expect(await count()).toEqual([1, 1, 1, 1, 1, 1, 1]);
    await store.commit({ wipe: 'keepOutbox' });
    expect(await count()).toEqual([0, 0, 0, 0, 0, 0, 1]);
    await store.commit(fill);
    await store.commit({ wipe: 'all' });
    expect(await count()).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('stores what comes with a wipe after it: marked items, and how many were given up', async () => {
    const store = new DexieStore(connect());
    const [a, b] = [queued(addBill(1), 1), queued(addBill(2), 2)];
    await store.commit({
      outboxPut: [a, b],
      groups: [local(G)],
      meta: { nextAt: 7, discarded: 1 },
    });
    const lost = { ...a, reason: 'identity' as const };
    await store.commit({
      wipe: 'keepOutbox',
      outboxPut: [lost],
      meta: { discarded: 3, wiped: true },
    });
    expect(await store.outbox()).toEqual([lost, b]);
    expect(await store.meta()).toEqual({ ...EMPTY_META, discarded: 3, wiped: true });
    expect(await store.groups()).toEqual([]);
  });

  it('gives settings that an older version did not write their defaults', async () => {
    const db = connect();
    await db.table('meta').put({ key: 'sync', value: { nextAt: 4 } });
    expect(await new DexieStore(db).meta()).toEqual({ ...EMPTY_META, nextAt: 4 });
  });

  it('leaves all tables as they were when a commit of 500 rows breaks off halfway', async () => {
    const db = connect();
    const store = new DexieStore(db);
    await store.commit({
      groups: [local(G)],
      entities: [entity(uuid('thing', 900))],
      outboxPut: [queued(addBill(1), 1)],
      meta: { nextAt: 3 },
    });
    let rows = 0;
    const { put } = IDBObjectStore.prototype;
    // Not a hook of Dexie, which would first look for each of the rows.
    const stopped = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...row
    ) {
      if (this.name === 'entities') rows += 1;
      if (rows === 250) throw new Error('stopped');
      return put.apply(this, row);
    });
    const entities = Array.from({ length: 500 }, (_, n) => entity(uuid('thing', n)));
    await expect(
      store.commit({ wipe: 'all', groups: [local(G2)], entities, meta: { nextAt: 9 } }),
    ).rejects.toThrow();
    stopped.mockRestore();
    expect(rows).toBe(250);
    expect((await store.groups()).map(({ id }) => id)).toEqual([G]);
    expect(await store.entities(G)).toEqual([entity(uuid('thing', 900))]);
    expect(await store.outbox()).toHaveLength(1);
    expect((await store.meta()).nextAt).toBe(3);
  });

  it('gives a place in the queue to the item that takes over from a deleted one', async () => {
    const store = new DexieStore(connect());
    const [a, b, c] = [queued(addBill(1), 1), queued(addBill(2), 2), queued(addBill(3), 1)];
    await store.commit({ outboxPut: [a, b] });
    await store.commit({ outboxPut: [c], outboxDel: [a.id] });
    expect(await store.outbox()).toEqual([c, b]);
    // Two items may also change places, and one that is put and deleted at once is gone.
    await store.commit({ outboxPut: [{ ...c, n: 2 }, { ...b, n: 1 }, a], outboxDel: [a.id] });
    expect((await store.outbox()).map(({ id }) => id)).toEqual([b.id, c.id]);
  });

  it('refuses two items at one place, also when both come at once', async () => {
    const store = new DexieStore(connect());
    const twice = [queued(addBill(1), 4), queued(addBill(2), 4)];
    await expect(store.commit({ outboxPut: twice })).rejects.toThrow();
    expect(await store.outbox()).toEqual([]);
  });

  it('gives 300 ops that came in any order in theirs, however many are asked for', async () => {
    const store = new DexieStore(connect());
    const ops = Array.from({ length: 300 }, (_, n) => ({ ...V1.op, seq: ((n * 7) % 300) + 1 }));
    await store.commit({ ops });
    const down = Array.from({ length: 300 }, (_, n) => 300 - n);
    const limit = Number.MAX_SAFE_INTEGER;
    expect((await store.ops(G, { limit })).map(({ seq }) => seq)).toEqual(down);
    expect((await store.ops(G, { before: 12, limit })).map(({ seq }) => seq)).toEqual(
      down.slice(-11),
    );
    expect((await store.opsOf(G, seat(1))).map(({ seq }) => seq)).toEqual(down.toReversed());
  });

  it('drops a group and keeps its queue, or drops that too', async () => {
    const store = new DexieStore(connect());
    const mine = queued(addSeat(1, seat(3)), 1);
    const other = queued(addBill(2, undefined, { g: G2 }), 2);
    await store.commit({ groups: [local(G), local(G2)], outboxPut: [mine, other] });
    await store.commit({ dropGroups: [{ g: G, keepOutbox: true }] });
    expect((await store.groups()).map(({ id }) => id)).toEqual([G2]);
    expect(await store.outbox()).toEqual([mine, other]);
    await store.commit({ dropGroups: [{ g: G, keepOutbox: false }] });
    expect(await store.outbox()).toEqual([other]);
  });

  it('takes note of files that are gone without keeping any', async () => {
    const store = new DexieStore(connect());
    await store.commit({ dropFiles: ['file'], meta: { nextAt: 2 } });
    expect((await store.meta()).nextAt).toBe(2);
    await store.commit({ dropFiles: ['file'] });
    await store.commit({});
  });

  it('shows a commit to another connection at once', async () => {
    const name = newName();
    const [here, there] = [new DexieStore(connect(name)), new DexieStore(connect(name))];
    expect(await there.group(G)).toBeNull();
    await here.commit({ groups: [local(G)] });
    expect(await there.group(G)).toEqual(local(G));
  });

  it('reads one state for a view, whatever another tab commits meanwhile', async () => {
    const name = newName();
    const [here, there] = [new DexieStore(connect(name)), new DexieStore(connect(name))];
    await here.commit({ groups: [local(G, { cursor: 1 })], entities: [entity(uuid('thing', 1))] });
    let landed: Promise<void> | null = null;
    const seen = await here.read(async (s: LocalStore) => {
      const before = await s.group(G);
      setTimeout(() => {
        landed = there.commit({
          groups: [local(G, { cursor: 2 })],
          entities: [entity(uuid('thing', 2))],
        });
      }, 0);
      // Long enough for the other commit, if it could.
      for (let n = 0; n < 50 || landed === null; n += 1) await s.meta();
      return {
        cursor: before?.cursor,
        things: (await s.entities(G)).length,
        outbox: await s.outbox(),
      };
    });
    expect(seen).toEqual({ cursor: 1, things: 1, outbox: [] });
    await landed;
    expect(await here.read((s) => s.entities(G))).toHaveLength(2);
    expect((await here.read((s) => viewGroup(s, G)))?.entities).toHaveLength(2);
  });

  it('writes nothing in a read', async () => {
    const store = new DexieStore(connect());
    await expect(store.read((s) => s.commit({ meta: { nextAt: 1 } }))).rejects.toThrow();
    expect((await store.meta()).nextAt).toBe(0);
  });

  describe('when the browser drops the connection', () => {
    const LOST = new DOMException(
      'Connection to Indexed Database server lost. Refresh the page to try again',
      'UnknownError',
    );
    /** Fails the next transactions as an iPhone does; the ones after them go through. */
    function lose(times: number): void {
      let left = times;
      between = (begin, ...given) => {
        left -= 1;
        if (left >= 0) throw LOST;
        return begin(...given);
      };
    }

    it('reads once more over a new one', async () => {
      const store = new DexieStore(connect());
      await store.commit({ groups: [local(G)] });
      lose(1);
      expect(await store.group(G)).toEqual(local(G));
      lose(1);
      expect(await store.read((s) => s.groups())).toEqual([local(G)]);
      lose(9);
      await expect(store.group(G)).rejects.toThrow('lost');
    });

    it('reads the settings and a sign-up once more too, and repeats no change', async () => {
      const db = connect();
      const [settings, signup] = [new SettingsStore(db), new SignupStore(db)];
      await settings.set({ theme: 'dark' });
      lose(1);
      expect((await settings.all()).theme).toBe('dark');
      lose(1);
      expect(await signup.get(0)).toBeNull();
      lose(1);
      await expect(settings.set({ theme: 'light' })).rejects.toThrow('lost');
      expect((await settings.all()).theme).toBe('dark');
    });

    it('does not repeat a read for any other error', async () => {
      const db = connect();
      const store = new DexieStore(db);
      await store.meta();
      let times = 0;
      await expect(
        store.read(() => {
          times += 1;
          return Promise.reject(new Error('no such luck'));
        }),
      ).rejects.toThrow('no such luck');
      expect(times).toBe(1);
    });

    it('says that a commit failed, and does not repeat it', async () => {
      const store = new DexieStore(connect());
      await store.commit({ meta: { nextAt: 1 } });
      lose(1);
      await expect(store.commit({ meta: { nextAt: 2 } })).rejects.toThrow('lost');
      expect((await store.meta()).nextAt).toBe(1);
      await store.commit({ meta: { nextAt: 3 } });
      expect((await store.meta()).nextAt).toBe(3);
    });

    it('leaves nothing of a commit in whose middle it went, and the next one lands', async () => {
      const db = connect();
      const store = new DexieStore(db);
      await store.commit({ groups: [local(G)], outboxPut: [queued(addBill(1), 1)] });
      let transaction: IDBTransaction | null = null;
      between = (begin, ...given) => (transaction = begin(...given));
      let rows = 0;
      const stop = (): void => {
        rows += 1;
        if (rows === 50) transaction?.abort();
      };
      db.entities.hook('creating', stop);
      const entities = Array.from({ length: 100 }, (_, n) => entity(uuid('thing', n)));
      const outboxDel = [uuid('op', 1)];
      await expect(store.commit({ wipe: 'keepOutbox', outboxDel, entities })).rejects.toThrow();
      db.entities.hook('creating').unsubscribe(stop);
      expect(rows).toBeGreaterThanOrEqual(50);
      between = null;
      expect(await store.outbox()).toHaveLength(1);
      expect(await store.groups()).toHaveLength(1);
      expect(await store.entities(G)).toEqual([]);
      await store.commit({ outboxDel });
      expect(await store.outbox()).toEqual([]);
    });
  });
});
