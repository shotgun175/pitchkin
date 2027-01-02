import { TEST_EPOCH } from '@pitchkin/testkit';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type PitchkinDb } from '../../../src/lib/db/schema';
import { SettingsStore, SignupStore } from '../../../src/lib/db/settings';
import { DexieStore } from '../../../src/lib/db/store';
import { G, local, seat } from '../../node/sync/helpers/make';
import { V1, writeV1 } from '../fixtures/db-v1';
import { databases, deleteDatabase, newName, until } from './names';

const open: Dexie[] = [];
/** Opens a database that is closed when the test is over. */
function connect(o: NonNullable<Parameters<typeof openDb>[0]> & { name: string }): PitchkinDb {
  const db = openDb({ reload: () => undefined, ...o });
  open.push(db);
  return db;
}
/** The app of a later day, which has one more table. */
function later(name: string): Dexie {
  const db = new Dexie(name);
  db.version(2).stores({ groups: 'id', words: 'word' });
  db.on('blocked', () => false);
  open.push(db);
  return db;
}
/**
 * What the browser tells a page when another tab wants a later version. It is a plain event with the same fields:
 * WebKit looks up which request an IDBVersionChangeEvent came from, one that a page made has none, and on Linux
 * the whole page is gone then. Those of the browser have one, and the app makes none.
 */
const wanted = (): Event =>
  Object.assign(new Event('versionchange'), { oldVersion: 10, newVersion: 20 });
// Should the page go away after all, the last of these lines says in which test.
// eslint-disable-next-line no-console -- the log of the run is where it has to stand
beforeEach(({ task }) => console.info(`begins: ${task.name}`));
afterEach(async () => {
  const names = new Set(open.map(({ name }) => name));
  for (const db of open.splice(0)) db.close();
  await Promise.all([...names].map(deleteDatabase));
});

describe('a database of version 1', () => {
  it('is read back row by row', async () => {
    const name = newName();
    await writeV1(name);
    const db = connect({ name });
    const store = new DexieStore(db);
    expect(await store.meta()).toEqual({ ...V1.meta, listed: false });
    expect(await store.groups()).toEqual([V1.group]);
    expect(await store.seats(G)).toEqual([V1.seat]);
    expect(await store.entities(G)).toEqual([V1.entity]);
    expect(await store.ops(G, { limit: 9 })).toEqual([V1.op]);
    expect(await store.opsOf(G, seat(1))).toEqual([V1.op]);
    expect(await store.outbox()).toEqual([V1.item]);
    expect(await db.events.toArray()).toEqual([V1.event]);
    expect((await new SettingsStore(db).all()).theme).toBe(V1.theme);
    expect(await new SignupStore(db).get(TEST_EPOCH)).toEqual(V1.signup);
  });

  it('is what the app of today writes, so that the fixture is no other database', async () => {
    const [mine, theirs] = [newName(), newName()];
    await writeV1(theirs);
    await connect({ name: mine }).open();
    const shape = async (name: string): Promise<unknown> => {
      const db = await new Promise<IDBDatabase>((done) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => done(request.result);
      });
      const tables = [...db.objectStoreNames].map((table) => {
        const store = db.transaction(table).objectStore(table);
        const indexes = [...store.indexNames].map((index) => {
          const { keyPath, unique } = store.index(index);
          return [index, keyPath, unique];
        });
        return [table, store.keyPath, indexes];
      });
      db.close();
      return [db.version, tables];
    };
    expect(await shape(mine)).toEqual(await shape(theirs));
  });
});

describe('another tab', () => {
  it('that deletes the database ends this one for good', async () => {
    const name = newName();
    const [deleted, reload] = [vi.fn(), vi.fn()];
    const db = connect({ name, deleted, reload });
    const store = new DexieStore(db);
    await store.commit({ groups: [local(G)] });
    await deleteDatabase(name);
    expect(deleted).toHaveBeenCalledTimes(1);
    for (const question of [() => store.groups(), () => store.read((s) => s.meta())])
      await expect(question()).rejects.toMatchObject({ name: 'DatabaseClosedError' });
    await expect(store.commit({ groups: [local(G)] })).rejects.toMatchObject({
      name: 'DatabaseClosedError',
    });
    expect(await databases()).not.toContain(name);
    expect(reload).not.toHaveBeenCalled();
  });

  it('that upgrades it waits until this one lets go, and keeps what is written meanwhile', async () => {
    const name = newName();
    let letGo = (): void => undefined;
    const upgrade = vi.fn(() => new Promise<void>((done) => (letGo = done)));
    const [deleted, reload] = [vi.fn(), vi.fn()];
    const store = new DexieStore(connect({ name, deleted, upgrade, reload }));
    await store.meta();
    const next = later(name);
    let isOpen = false;
    const opened = next.open().then(() => (isOpen = true));
    await until(() => upgrade.mock.calls.length > 0);
    await store.commit({ groups: [local(G)] });
    expect(isOpen).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    letGo();
    await opened;
    expect(await next.table('groups').toArray()).toEqual([local(G)]);
    expect(upgrade).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(deleted).not.toHaveBeenCalled();
    await expect(store.meta()).rejects.toMatchObject({ name: 'DatabaseClosedError' });
  });

  it('that deletes it while this one still waits for an upgrade is heard at once', async () => {
    const name = newName();
    const [deleted, reload] = [vi.fn(), vi.fn()];
    const upgrade = vi.fn(() => new Promise<void>(() => undefined));
    const db = connect({ name, deleted, upgrade, reload });
    await new DexieStore(db).meta();
    // Two tabs may want it, and the forms that are open here are asked once.
    for (let n = 0; n < 2; n += 1) db.backendDB().dispatchEvent(wanted());
    expect(upgrade).toHaveBeenCalledTimes(1);
    await deleteDatabase(name);
    expect(deleted).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each<[string, (name: string) => Promise<unknown>]>([
    ['deletes', deleteDatabase],
    ['upgrades', (name) => later(name).open()],
  ])('that %s it does not wait for one that was closed while it opened', async (_, change) => {
    const name = newName();
    const [deleted, reload] = [vi.fn(), vi.fn()];
    await new DexieStore(connect({ name })).meta();
    for (const other of open) other.close();
    const db = connect({ name, deleted, reload });
    const ask = IDBFactory.prototype.open;
    const asked = vi.spyOn(IDBFactory.prototype, 'open').mockImplementationOnce(function (
      this: IDBFactory,
      ...args
    ) {
      // Right after it has asked, and surely before it has the answer.
      queueMicrotask(() => db.close());
      return ask.apply(this, args);
    });
    expect(await db.open().catch(() => 'closed')).toBe('closed');
    asked.mockRestore();
    let isDone = false;
    void change(name).then(() => (isDone = true));
    await until(() => isDone, 1_000);
    expect(deleted).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a connection that the browser closes', () => {
  /** Closes it as the browser does. */
  function drop(db: PitchkinDb): void {
    const connection = db.backendDB();
    connection.close();
    connection.dispatchEvent(new Event('close'));
  }

  it('is made again when the database is still there', async () => {
    const deleted = vi.fn();
    const db = connect({ name: newName(), deleted });
    const store = new DexieStore(db);
    await store.commit({ groups: [local(G)] });
    drop(db);
    expect(await store.groups()).toEqual([local(G)]);
    await store.commit({ meta: { nextAt: 1 } });
    expect(deleted).not.toHaveBeenCalled();
  });

  it('ends this tab when the browser emptied its storage, and nothing makes a new one', async () => {
    const name = newName();
    const deleted = vi.fn();
    const db = connect({ name, deleted });
    const store = new DexieStore(db);
    await store.commit({ groups: [local(G)] });
    db.backendDB().onversionchange = null;
    drop(db);
    await deleteDatabase(name);
    await until(() => deleted.mock.calls.length > 0);
    await expect(store.groups()).rejects.toMatchObject({ name: 'DatabaseClosedError' });
    await expect(store.commit({ groups: [local(G)] })).rejects.toThrow();
    expect(await databases()).not.toContain(name);
    expect(deleted).toHaveBeenCalledTimes(1);
  });
});
