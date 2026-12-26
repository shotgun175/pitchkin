import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, AppPorts } from '../../../src/lib/app/app.svelte';
import { CHANNEL, type Told } from '../../../src/lib/app/channel';
import { clearMarker, hasMarker, leftovers, PENDING, setMarker } from '../../../src/lib/app/wipe';
import { call } from '../../../src/lib/auth/api';
import { openDb } from '../../../src/lib/db/schema';
import { DexieStore } from '../../../src/lib/db/store';
import { SYNC_LOCK, type Reply } from '../../../src/lib/sync';
import { FakeWeb, type Answer } from '../../node/auth/web';
import { addBill } from '../../node/sync/helpers/make';
import { ANA } from '../../node/sync/helpers/phone';
import { deleteDatabase, until } from '../db/names';
import { FakePush } from '../fixtures/fake-push';
import { asks, GUEST, MOM, problem, World } from './tab';

// A phone is signed out from elsewhere, and while one page empties it others go on.

const SIGN_OUT = '/api/auth/signout';
/** A page that the browser froze: its timers stand still too, so no step of it ends by a limit. */
const FROZEN: Partial<AppPorts> = { limit: () => () => undefined };

let world: World;
beforeEach(() => {
  localStorage.clear();
  world = new World();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await world.end();
  localStorage.clear();
  for (const key of await caches.keys()) await caches.delete(key);
});

/** The server ends the session, as a sign-out does. */
const signsOut = ({ path }: { path: string }): Reply | null => {
  if (path !== SIGN_OUT) return null;
  world.session = null;
  return { kind: 'ok', body: {} };
};

/** One tab hears that the phone was signed out from elsewhere; the cookie went with that answer. */
function hears(app: App): void {
  world.session = null;
  app['heed'](problem(401, 'device_revoked'), app['signIns'], app.identity?.tag ?? null);
  app['endIfRevoked']();
}

/** Waits for what is still on its way: a word to the other tabs, or a database that is deleted. */
const moment = (): Promise<void> => new Promise((done) => setTimeout(done, 300));

/** Says that a page has come to the step that is held. */
let isStanding = false;
/**
 * Holds the next look at the workers, which is the first step of a wipe, until it is let go.
 *
 * @param workers What the page sees when it goes on.
 */
function holdNext(workers: unknown[] = []): () => void {
  isStanding = false;
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((done) => (letGo = done));
  vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockImplementationOnce(async () => {
    isStanding = true;
    await held;
    return workers as ServiceWorkerRegistration[];
  });
  return letGo;
}

/** A page that stands still in the first step of the emptying, and what lets it go on. */
async function standing(
  first: () => void = () => undefined,
  workers: unknown[] = [],
): Promise<{ one: App; goOn: () => Promise<void> }> {
  const one = await world.started(FROZEN);
  first();
  const letGo = holdNext(workers);
  hears(one);
  expect(one.phase).toBe('ending');
  await until(() => isStanding);
  const goOn = async (): Promise<void> => {
    letGo();
    await until(() => one.phase === 'ended');
    await moment();
  };
  return { one, goOn };
}

/** Mom comes in on a phone that is clean, and types a bill without a network. */
async function momTypes(app: App): Promise<void> {
  await app.enter(asks(world, MOM));
  await world.quiet();
  await world.network(false);
  await app.create(addBill(1));
}
const whatIsHere = async (app: App): Promise<unknown> => [
  app.phase,
  app.identity,
  (await app.store.outbox().catch(() => [])).length,
];

describe('a page that stands still while it empties the phone', () => {
  it('leaves the next person and their bill alone when another page has finished', async () => {
    const { goOn } = await standing();
    const next = await world.started();
    expect([next.phase, next.pending, hasMarker()]).toEqual(['signed_out', false, false]);
    await momTypes(next);
    await goOn();
    expect(await whatIsHere(next)).toEqual(['ready', MOM, 1]);
    expect(hasMarker()).toBe(false);
  });

  it('leaves them alone also when another tab that heard the same was faster', async () => {
    const two = await world.started();
    const { goOn } = await standing();
    hears(two);
    await until(() => two.phase === 'ended');
    expect(await leftovers(world.name)).toEqual([]);
    const next = await world.started();
    await momTypes(next);
    await goOn();
    expect(await whatIsHere(next)).toEqual(['ready', MOM, 1]);
  });

  it.each(['its own marker', 'the marker of a sign-out that was begun here'])(
    'leaves alone the marker of a sign-out that they have begun without a network, when it went by %s',
    async (which) => {
      const { goOn } = await standing(() => {
        if (which !== 'its own marker') setMarker();
      });
      const next = await world.started();
      await momTypes(next);
      expect(await next.signOut({ waiting: 1, blocked: 0 })).toEqual({ ended: 'offline' });
      const mark = localStorage.getItem(PENDING);
      expect(mark).not.toBeNull();
      await goOn();
      // The server hears of it at the next start.
      expect(localStorage.getItem(PENDING)).toBe(mark);
    },
  );

  it('puts no marker on the phone of the next person when a step of it fails', async () => {
    const { goOn } = await standing();
    const next = await world.started();
    await momTypes(next);
    await caches.open('receipts');
    vi.spyOn(CacheStorage.prototype, 'delete').mockRejectedValue(new Error('no'));
    await goOn();
    expect(hasMarker()).toBe(false);
  });

  it('gives way to somebody who comes in meanwhile in a tab that is open', async () => {
    const two = await world.started();
    world.session = null;
    await world.pass(31_000);
    expect(two.phase).toBe('signed_out');
    const { goOn } = await standing();
    await momTypes(two);
    await goOn();
    expect(await whatIsHere(two)).toEqual(['ready', MOM, 1]);
    expect(hasMarker()).toBe(false);
  });

  it('gives way also to somebody of whom only a round finds out', async () => {
    const two = await world.started();
    // A round soon after the last one would wait.
    await world.pass(5_000);
    // The answer to the next one waits, and by then somebody has come in elsewhere under the same cookie.
    let answer = (): void => undefined;
    const waits = new Promise<null>((done) => (answer = () => done(null)));
    world.before = ({ path }) => (path === '/api/sync' ? waits : null);
    const { length } = world.syncs;
    void two.syncNow('change');
    await until(() => world.syncs.length > length);
    // The page itself has no round of its own then.
    const one = world.tab(FROZEN);
    const letGo = holdNext();
    const opened = one.start();
    await until(() => one.phase === 'ready');
    hears(one);
    await until(() => isStanding);
    world.session = MOM;
    answer();
    await until(() => two.identity?.tag === MOM.tag);
    await world.network(false);
    await two.create(addBill(1));
    letGo();
    await until(() => one.phase === 'ended');
    await opened;
    await moment();
    expect(await whatIsHere(two)).toEqual(['ready', MOM, 1]);
  });

  it('ends no notices that belong to the next person', async () => {
    const unsubscribe = vi.fn(() => Promise.resolve(true));
    const pushManager = { getSubscription: () => Promise.resolve({ unsubscribe }) };
    const { goOn } = await standing(undefined, [{ pushManager }]);
    const next = await world.started();
    await next.enter(asks(world, MOM));
    await world.quiet();
    await goOn();
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  describe('on a phone that has no room for the marker', () => {
    let hasRoom: () => void;
    const noRoom = (): void => {
      const real = Storage.prototype.setItem;
      const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key,
        value,
      ) {
        if (key === PENDING) throw new DOMException('full', 'QuotaExceededError');
        real.call(this, key, value);
      });
      hasRoom = () => full.mockRestore();
    };

    it('leaves the next person and their bill alone', async () => {
      const { goOn } = await standing(noRoom);
      expect(hasMarker()).toBe(false);
      const next = await world.started();
      await momTypes(next);
      await goOn();
      expect(await whatIsHere(next)).toEqual(['ready', MOM, 1]);
    });

    it('leaves alone the marker of a sign-out that they have begun since', async () => {
      const { goOn } = await standing(noRoom);
      const next = await world.started();
      await momTypes(next);
      hasRoom();
      expect(await next.signOut({ waiting: 1, blocked: 0 })).toEqual({ ended: 'offline' });
      const mark = localStorage.getItem(PENDING);
      expect(mark).not.toBeNull();
      await goOn();
      expect(localStorage.getItem(PENDING)).toBe(mark);
    });
  });

  it.each(['goes on', 'is gone'])(
    'leaves nothing of the last person when the phone cannot store who came, and the page %s',
    async (how) => {
      const two = await world.started();
      await world.network(false);
      await two.create(addBill(1));
      const { one, goOn } = await standing();
      const real = DexieStore.prototype.commit;
      const full = vi.spyOn(DexieStore.prototype, 'commit').mockImplementation(function (
        this: DexieStore,
        c,
      ) {
        const isNews = c.meta?.identity?.tag === MOM.tag;
        return isNews
          ? Promise.reject(new DOMException('full', 'QuotaExceededError'))
          : real.call(this, c);
      });
      await expect(two.enter(asks(world, MOM))).rejects.toThrow('full');
      expect(hasMarker()).toBe(true);
      await world.stop(two);
      full.mockRestore();
      if (how === 'goes on') await goOn();
      else await world.stop(one);
      world.before = () => ({ kind: 'offline' });
      const next = await world.started();
      expect([next.phase, next.identity]).toEqual(['signed_out', null]);
      expect((await next.store.groups().catch(() => [])).length).toBe(0);
    },
  );
});

describe('a page that stood still before it heard of the sign-out', () => {
  let web: FakeWeb;
  beforeEach(() => {
    web = new FakeWeb().install();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['a screen', 'the notices'])(
    'leaves the next person alone, when %s asked for the last one',
    async (who) => {
      const fake = new FakePush();
      world.server.config = await fake.config(null);
      let hear: (() => void) | null = null;
      const revoked = <T>(answer: T): Promise<T> =>
        new Promise((done) => (hear = () => done(answer)));
      web.answer = () => revoked<Answer>({ status: 401, json: { code: 'device_revoked' } });
      world.before = ({ path }) =>
        path === '/api/push/subscription' ? revoked(problem(401, 'device_revoked')) : null;
      const one = await world.started();
      const late = await world.started({ push: fake.browser });
      await world.pass(5_000);
      const asked: Promise<unknown> =
        who === 'a screen'
          ? call('POST', '/api/auth/passkey/options', { purpose: 'add' })
          : late.turnOnNotices().catch(() => undefined);
      await until(() => hear !== null);
      // From here on that page stands still: what the others say waits for it.
      const channel = late['channel'] as BroadcastChannel;
      const hearsWord = channel.onmessage as (e: MessageEvent) => void;
      const words: MessageEvent[] = [];
      channel.onmessage = (e) => void words.push(e as MessageEvent);
      world.before = signsOut;
      expect(await one.signOut(null)).toEqual({ ended: 'online' });
      await world.stop(one);
      const next = await world.started();
      await momTypes(next);
      expect(words.length).toBeGreaterThan(0);
      (hear as (() => void) | null)?.();
      await asked;
      await until(() => late.phase === 'ended');
      for (const word of words) hearsWord.call(channel, word);
      await moment();
      expect(await whatIsHere(next)).toEqual(['ready', MOM, 1]);
      expect(hasMarker()).toBe(false);
    },
  );

  it('keeps nobody from typing while it stands still again', async () => {
    const late = await world.started(FROZEN);
    const { signIns } = late as unknown as { signIns: number };
    const tag = late.identity?.tag ?? null;
    (late['channel'] as BroadcastChannel).onmessage = null;
    const other = await world.started();
    hears(other);
    await until(() => other.phase === 'ended');
    const next = await world.started();
    await next.enter(asks(world, MOM));
    await world.quiet();
    await world.network(false);
    const goOn = holdNext();
    late['heed'](problem(401, 'device_revoked'), signIns, tag);
    late['endIfRevoked']();
    await moment();
    await next.create(addBill(1));
    goOn();
    await until(() => late.phase === 'ended');
    await moment();
    expect(await whatIsHere(next)).toEqual(['ready', MOM, 1]);
    expect(hasMarker()).toBe(false);
  });

  it('leaves alone a page on which nobody has come in yet, when another tab has emptied the phone', async () => {
    const [one, late] = [await world.started(), await world.started()];
    const channel = late['channel'] as BroadcastChannel;
    const hearsWord = channel.onmessage as (e: MessageEvent) => void;
    const words: MessageEvent[] = [];
    channel.onmessage = (e) => void words.push(e as MessageEvent);
    // With its answer the browser deletes the storage, and the marker with it.
    world.before = (r) => {
      const answer = signsOut(r);
      if (answer !== null) localStorage.clear();
      return answer;
    };
    expect(await one.signOut(null)).toEqual({ ended: 'online' });
    await world.stop(one);
    const next = await world.started();
    // It hears the answer first when it wakes, and the word right after it.
    hears(late);
    expect(words.length).toBeGreaterThan(0);
    for (const word of words) hearsWord.call(channel, word);
    await until(() => late.phase === 'ended');
    await moment();
    expect([next.phase, next.reason, hasMarker()]).toEqual(['signed_out', null, false]);
    await momTypes(next);
    expect(await whatIsHere(next)).toEqual(['ready', MOM, 1]);
  });

  // A late tab sets its marker before it can know that all is done, and takes it back 1 to 47 ms later.
  it.each([1, 20, 47])(
    'leaves alone a page that hears that somebody came or went, with its marker there for %i ms',
    async (ms) => {
      world.session = null;
      const next = await world.started();
      expect(next.phase).toBe('signed_out');
      setMarker('elsewhere');
      const other = new BroadcastChannel(CHANNEL);
      other.postMessage({ t: 'who' } satisfies Told);
      other.close();
      await new Promise((done) => setTimeout(done, ms));
      clearMarker();
      // It waits half a second before it believes such a marker.
      await new Promise((done) => setTimeout(done, 900));
      await world.quiet();
      expect([next.phase, next.reason]).toEqual(['signed_out', null]);
      await momTypes(next);
      expect(await whatIsHere(next)).toEqual(['ready', MOM, 1]);
    },
  );

  it('goes on with what another tab has told of, and has not finished', async () => {
    const { one, goOn } = await standing();
    // The round that heard of it has emptied the store, so nobody is here any more.
    const db = openDb({ name: world.name });
    await new DexieStore(db).commit({ meta: { identity: null } });
    db.close();
    await caches.open('receipts');
    const other = new BroadcastChannel(CHANNEL);
    const mark = localStorage.getItem(PENDING);
    expect(mark).not.toBeNull();
    other.postMessage({ t: 'wipe', why: 'revoked', mark } satisfies Told);
    other.close();
    await moment();
    await goOn();
    expect(one.reason).toBe('revoked');
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('leaves alone the marker that is there already', async () => {
    const late = await world.started(FROZEN);
    const { signIns } = late as unknown as { signIns: number };
    const tag = late.identity?.tag ?? null;
    (late['channel'] as BroadcastChannel).onmessage = null;
    await late.enter(asks(world, MOM));
    await world.quiet();
    setMarker();
    const mark = localStorage.getItem(PENDING);
    late['signIns'] = signIns;
    late['heed'](problem(401, 'device_revoked'), signIns, tag);
    late['endIfRevoked']();
    await until(() => late.phase === 'ended');
    expect(localStorage.getItem(PENDING)).toBe(mark);
    expect(await databases()).toContain(world.name);
  });
});

describe('the emptying of a phone', () => {
  it('tells nobody and deletes nothing while the lock of the sync is held', async () => {
    const [one, two] = [await world.started(), await world.started()];
    let letGo = (): void => undefined;
    const held = navigator.locks.request(
      SYNC_LOCK,
      () => new Promise<void>((done) => (letGo = done)),
    );
    hears(one);
    await until(async () => ((await navigator.locks.query()).pending ?? []).length > 0);
    await moment();
    expect([one.phase, two.phase]).toEqual(['ending', 'ready']);
    expect(await leftovers(world.name)).toContain(`database:${world.name}`);
    letGo();
    await held;
    await until(() => one.phase === 'ended' && two.phase === 'ended');
    expect(await leftovers(world.name)).toEqual([]);
  });

  it.each(['before it began', 'while it waited for the lock'])(
    'leaves alone somebody who has come in meanwhile, and a marker that was set %s',
    async (when) => {
      const mark = 'here:hers';
      const one = await world.started();
      let letGo = (): void => undefined;
      void navigator.locks.request(SYNC_LOCK, () => new Promise<void>((done) => (letGo = done)));
      if (when === 'before it began') localStorage.setItem(PENDING, mark);
      hears(one);
      await until(async () => ((await navigator.locks.query()).pending ?? []).length > 0);
      const db = openDb({ name: world.name });
      await new DexieStore(db).commit({ meta: { identity: MOM } });
      db.close();
      localStorage.setItem(PENDING, mark);
      letGo();
      await until(() => one.phase === 'ended');
      expect(localStorage.getItem(PENDING)).toBe(mark);
      expect(await databases()).toContain(world.name);
    },
  );

  it('holds that lock from the last look until the marker is gone', async () => {
    const one = await world.started();
    let letGo = (): void => undefined;
    vi.spyOn(CacheStorage.prototype, 'keys').mockImplementationOnce(async () => {
      await new Promise<void>((done) => (letGo = done));
      return [];
    });
    hears(one);
    await until(async () => !(await databases()).includes(world.name));
    const isFree = (): Promise<boolean> =>
      navigator.locks.request(SYNC_LOCK, { ifAvailable: true }, (lock) => lock !== null);
    expect([await isFree(), hasMarker()]).toEqual([false, true]);
    letGo();
    await until(() => one.phase === 'ended');
    expect([await isFree(), hasMarker()]).toEqual([true, false]);
  });

  it('does not wait for that lock for ever', async () => {
    const one = await world.started();
    let letGo = (): void => undefined;
    void navigator.locks.request(SYNC_LOCK, () => new Promise<void>((done) => (letGo = done)));
    world.takes = (ms) => (ms === 40_000 ? 50 : ms);
    hears(one);
    await until(() => one.phase === 'ended');
    expect(await leftovers(world.name)).toEqual([]);
    letGo();
  });

  it.each([
    ['an account', ANA, ANA],
    ['a guest', GUEST, GUEST],
    ['a guest who has signed in since, and is the same device', GUEST, ANA],
  ])('is done for %s of whom the server said it', async (_who, first, then) => {
    world.session = first;
    const app = await world.started();
    const tag = app.identity?.tag ?? null;
    if (then !== first) await app.enter(asks(world, then));
    await world.quiet();
    world.session = null;
    app['heed'](problem(401, 'device_revoked'), app['signIns'], tag);
    app['endIfRevoked']();
    await until(() => app.phase === 'ended');
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('is done, and leaves no database, where there is none any more', async () => {
    const app = await world.started();
    const tag = app.identity?.tag ?? null;
    await deleteDatabase(world.name);
    await caches.open('receipts');
    app['heed'](problem(401, 'device_revoked'), app['signIns'], tag);
    app['endIfRevoked']();
    await until(() => app.phase === 'ended' && app.reason === 'revoked');
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('is done under the marker that is there, also one of an older version', async () => {
    const one = await world.started();
    localStorage.setItem(PENDING, '1');
    hears(one);
    expect(localStorage.getItem(PENDING)).toBe('1');
    await until(() => one.phase === 'ended');
    expect(await leftovers(world.name)).toEqual([]);
  });
});

/** The names of the databases that are here. */
const databases = async (): Promise<(string | undefined)[]> =>
  (await indexedDB.databases()).map(({ name }) => name);

it('leaves the marker of a sign-out that a person asked for, whoever comes in meanwhile', async () => {
  world.session = null;
  const app = await world.started();
  setMarker();
  const mark = localStorage.getItem(PENDING);
  await app.enter(asks(world, MOM));
  expect(mark).not.toBeNull();
  expect(localStorage.getItem(PENDING)).toBe(mark);
});

describe('a tab that has ended', () => {
  it('goes on saying why when the phone of the next person is signed out from elsewhere', async () => {
    const [one, two] = [await world.started(), await world.started()];
    world.before = signsOut;
    await one.signOut(null);
    await until(() => two.phase === 'ended');
    expect(two.reason).toBe('other_tab');
    await world.stop(one);
    const next = await world.started();
    await next.enter(asks(world, MOM));
    await world.quiet();
    hears(next);
    await until(() => next.phase === 'ended');
    await moment();
    expect([next.reason, two.reason]).toEqual(['revoked', 'other_tab']);
  });

  it.each(['offline', 'unfinished'] as const)(
    'goes on saying that its own sign-out is %s, whatever it hears first',
    async (reason) => {
      const [one, two] = [await world.started(), await world.started()];
      one['show']('ended', reason);
      hears(two);
      await until(() => two.phase === 'ended');
      await moment();
      expect(one.reason).toBe(reason);
    },
  );
});
