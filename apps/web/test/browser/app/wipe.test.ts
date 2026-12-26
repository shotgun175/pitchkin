import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNEL } from '../../../src/lib/app/channel';
import {
  hasMarker,
  leftovers,
  PENDING,
  setMarker,
  wipePhone,
  type WipeStep,
} from '../../../src/lib/app/wipe';
import { realLimit, type Limit } from '../../../src/lib/app/lock';
import { openDb, type PitchkinDb } from '../../../src/lib/db/schema';
import { DexieStore } from '../../../src/lib/db/store';
import { G, local } from '../../node/sync/helpers/make';
import { deleteDatabase, newName } from '../db/names';

const MARK = `storage:${PENDING}`;

let name = '';
let db: PitchkinDb;
let told: unknown[] = [];
/** How long the steps were given; a test that waits for the end of one cuts that short. */
let waits: number[] = [];
const limit: Limit = (ms, fn) => {
  waits.push(ms);
  return realLimit(ms / 6, fn);
};
let channel: BroadcastChannel;

/** Fills the phone with all that a wipe has to find. */
beforeEach(async () => {
  name = newName();
  told = [];
  waits = [];
  localStorage.clear();
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = ({ data }) => told.push(data);
  db = openDb({ name });
  await new DexieStore(db).commit({ groups: [local(G)] });
  await caches.open('receipts');
  await caches.open('app-1');
  setMarker();
  localStorage.setItem('other', '1');
  sessionStorage.setItem('scroll', '1');
});
afterEach(async () => {
  vi.restoreAllMocks();
  db.close();
  channel.close();
  localStorage.clear();
  sessionStorage.clear();
  await deleteDatabase(name);
  for (const key of await caches.keys()) await caches.delete(key);
});

describe('the wipe', () => {
  it('leaves the marker alone, also with another tab that has the database open', async () => {
    const mark = localStorage.getItem(PENDING);
    expect((await leftovers(name)).sort()).toEqual(
      [
        `database:${name}`,
        'cache:receipts',
        'cache:app-1',
        MARK,
        'storage:other',
        'session:scroll',
      ].sort(),
    );
    expect(await wipePhone(name)).toEqual([]);
    expect(await leftovers(name)).toEqual([MARK]);
    expect(hasMarker()).toBe(true);
    expect(mark).not.toBeNull();
    await vi.waitFor(() => expect(told).toEqual([{ t: 'wipe', why: 'other_tab', mark }]));
    expect(db.isOver).toBe(true);
  });

  it('is clean on a phone that has nothing', async () => {
    await wipePhone(name);
    localStorage.clear();
    sessionStorage.clear();
    expect(await wipePhone(name)).toEqual([]);
    expect(await leftovers(name)).toEqual([]);
  });

  it('is clean when the database was deleted before', async () => {
    await deleteDatabase(name);
    expect(await wipePhone(name)).toEqual([]);
    expect(await leftovers(name)).toEqual([MARK]);
  });

  /** Everything that is stored goes at once, as when the server tells the browser to clear it. */
  const vanish = async (): Promise<void> => {
    localStorage.clear();
    sessionStorage.clear();
    await deleteDatabase(name);
    for (const key of await caches.keys()) await caches.delete(key);
  };
  /** The call of the browser that each step makes first, and which can be watched. */
  const calls = {
    tabs: [BroadcastChannel.prototype, 'postMessage'],
    database: [indexedDB, 'deleteDatabase'],
    caches: [caches, 'keys'],
  } as const satisfies Partial<Record<WipeStep, readonly [object, string]>>;

  it.each(Object.keys(calls) as (keyof typeof calls)[])(
    'is clean when all storage vanishes before the step %s',
    async (step) => {
      const [holder, method] = calls[step] as unknown as [Record<string, () => unknown>, string];
      const real = holder[method] as () => unknown;
      let isDone = false;
      const gone = vi.spyOn(holder, method);
      gone.mockImplementation(function (this: unknown, ...args: []) {
        if (!isDone) {
          isDone = true;
          // The database goes with a call of its own, which is not the one that is watched.
          gone.mockRestore();
          void vanish();
        }
        return real.apply(this, args);
      });
      expect(await wipePhone(name)).toEqual([]);
      await vanish();
      expect(isDone).toBe(true);
      expect(await leftovers(name)).toEqual([]);
    },
  );

  it.each(Object.keys(calls) as (keyof typeof calls)[])(
    'does the other steps when the step %s throws, and names it',
    async (step) => {
      const [holder, method] = calls[step] as unknown as [Record<string, () => unknown>, string];
      const broken = vi.spyOn(holder, method).mockImplementation(() => {
        throw new Error('no');
      });
      const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      // A word that was not told leaves nothing, and a browser that shows no caches has kept none.
      expect(await wipePhone(name)).toEqual(step === 'database' ? [step] : []);
      expect(said.mock.calls.map(([event]) => event as unknown)).toEqual([`wipe_failed_${step}`]);
      broken.mockRestore();
      const left = await leftovers(name);
      expect(left).not.toContain('storage:other');
      expect(left).not.toContain('session:scroll');
      expect(left.some((what) => what.startsWith('cache:'))).toBe(step === 'caches');
      expect(left.includes(`database:${name}`)).toBe(step === 'database');
    },
  );

  it('goes on after three seconds when a step never ends', async () => {
    vi.spyOn(caches, 'keys').mockReturnValue(new Promise(() => undefined));
    expect(await wipePhone(name, { limit })).toEqual(['caches']);
    // Each step may take as long, and the look at what is left of the one that hangs.
    expect(new Set(waits)).toEqual(new Set([3_000]));
    expect(localStorage.getItem('other')).toBeNull();
  });

  it('counts a database that something still holds as not deleted', async () => {
    db.close();
    const held = await new Promise<IDBDatabase>((done) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => done(request.result);
    });
    expect(await wipePhone(name, { limit })).toEqual(['database']);
    held.close();
  });

  it('ends the notices, the badge, the push and the worker', async () => {
    const seen: string[] = [];
    const note = { close: () => seen.push('notice') };
    const registration = {
      scope: `${location.origin}/`,
      getNotifications: () => Promise.resolve([note, note]),
      pushManager: {
        getSubscription: () =>
          Promise.resolve({
            unsubscribe: () => {
              seen.push('push');
              return Promise.resolve(true);
            },
          }),
      },
      unregister: () => {
        seen.push('worker');
        return Promise.resolve(true);
      },
    };
    vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockResolvedValue([
      registration as unknown as ServiceWorkerRegistration,
    ]);
    const clearAppBadge = vi.fn(() => {
      seen.push('badge');
      return Promise.resolve();
    });
    Object.defineProperty(navigator, 'clearAppBadge', { value: clearAppBadge, configurable: true });
    try {
      expect(await wipePhone(name)).toEqual([]);
    } finally {
      Reflect.deleteProperty(navigator, 'clearAppBadge');
    }
    expect(seen).toEqual(['push', 'notice', 'notice', 'badge', 'worker']);
  });
});
