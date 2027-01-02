import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNEL } from '../../../src/lib/app/channel';
import {
  hasMarker,
  leftovers,
  noteWorker,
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
import { fakeBadge } from '../fixtures/badge';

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

  /** Has the browser show one worker with these parts. */
  const workerWith = (parts: Record<string, unknown>): void => {
    const registration = { scope: `${location.origin}/`, ...parts };
    vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockResolvedValue([
      registration as unknown as ServiceWorkerRegistration,
    ]);
  };

  it('ends the badge, the push, then the notices that came until then, and the worker', async () => {
    const seen: string[] = [];
    const sees = <T>(what: string, answer: T): Promise<T> => {
      seen.push(what);
      return Promise.resolve(answer);
    };
    const note = { close: () => seen.push('notice') };
    workerWith({
      getNotifications: () => Promise.resolve([note, note]),
      pushManager: {
        getSubscription: () => Promise.resolve({ unsubscribe: () => sees('push', true) }),
      },
      unregister: () => sees('worker', true),
    });
    const badgeAsBefore = fakeBadge(() => sees('badge', undefined));
    try {
      expect(await wipePhone(name)).toEqual([]);
    } finally {
      badgeAsBefore();
    }
    expect(seen).toEqual(['badge', 'push', 'notice', 'notice', 'worker']);
  });

  it('ends the worker that the page knows of when the browser lists none', async () => {
    vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockResolvedValue([]);
    const unregister = vi.fn(() => Promise.resolve(true));
    noteWorker({ unregister } as unknown as ServiceWorkerRegistration);
    try {
      expect(await wipePhone(name)).toEqual([]);
    } finally {
      noteWorker(null);
    }
    expect(unregister).toHaveBeenCalledOnce();
  });

  it.each(['pushManager', 'getNotifications'])(
    'has deleted what the person made before it asks for %s, by which a page may break down',
    async (which) => {
      let left: string[] | null = null;
      const asked = async (): Promise<null> => {
        const names = (await indexedDB.databases()).map((each) => each.name ?? '');
        left ??= [...names.filter((each) => each === name), ...(await caches.keys())];
        return null;
      };
      workerWith({
        ...(which === 'pushManager'
          ? { pushManager: { getSubscription: asked } }
          : { getNotifications: asked }),
        unregister: () => Promise.resolve(true),
      });
      await wipePhone(name);
      expect(left).toEqual([]);
    },
  );

  it('ends no notices of somebody who came while the browser looked for them', async () => {
    const unsubscribe = vi.fn(() => Promise.resolve(true));
    const mark = localStorage.getItem(PENDING);
    workerWith({
      pushManager: {
        getSubscription: () => {
          localStorage.removeItem(PENDING);
          return Promise.resolve({ unsubscribe });
        },
      },
    });
    expect(await wipePhone(name, { mark })).toEqual([]);
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it.each([
    ['refuses', () => Promise.reject(new Error('no'))],
    ['never answers', () => new Promise(() => undefined)],
  ])(
    'says so when the browser %s to list the notices, and goes on',
    async (_, getNotifications) => {
      const unregister = vi.fn(() => Promise.resolve(true));
      workerWith({ getNotifications, unregister });
      const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      // What a notice says names nobody, so one that stays keeps no sign-out open.
      expect(await wipePhone(name, { limit })).toEqual([]);
      expect(said.mock.calls.map(([event]) => event as unknown)).toEqual(['wipe_failed_notices']);
      expect(unregister).toHaveBeenCalledOnce();
      expect(localStorage.getItem('other')).toBeNull();
    },
  );
});
