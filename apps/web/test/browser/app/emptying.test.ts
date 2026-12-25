import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, AppPorts } from '../../../src/lib/app/app.svelte';
import { hasMarker, leftovers, PENDING, setMarker } from '../../../src/lib/app/wipe';
import { SYNC_LOCK, type Reply } from '../../../src/lib/sync';
import { addBill } from '../../node/sync/helpers/make';
import { until } from '../db/names';
import { asks, MOM, problem, World } from './tab';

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
  app['heed'](problem(401, 'device_revoked'), app['signIns']);
  app['endIfRevoked']();
}

/** Holds the next look at the workers, which is the first step of a wipe, until it is let go. */
function holdNext(): () => void {
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((done) => (letGo = done));
  vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockImplementationOnce(async () => {
    await held;
    return [];
  });
  return letGo;
}

/** A page that stands still in the first step of the emptying, and what lets it go on. */
async function standing(
  first: () => void = () => undefined,
): Promise<{ one: App; goOn: () => Promise<void> }> {
  const one = await world.started(FROZEN);
  first();
  const letGo = holdNext();
  hears(one);
  expect([one.phase, hasMarker()]).toEqual(['ending', true]);
  const goOn = async (): Promise<void> => {
    letGo();
    await until(() => one.phase === 'ended');
    // A word to the other tabs is on its way for a moment, and a database that is deleted too.
    await new Promise((done) => setTimeout(done, 300));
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
    await new Promise((done) => setTimeout(done, 300));
    expect([one.phase, two.phase]).toEqual(['ending', 'ready']);
    expect(await leftovers(world.name)).toContain(`database:${world.name}`);
    letGo();
    await held;
    await until(() => one.phase === 'ended' && two.phase === 'ended');
    expect(await leftovers(world.name)).toEqual([]);
  });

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
    await new Promise((done) => setTimeout(done, 300));
    expect([next.reason, two.reason]).toEqual(['revoked', 'other_tab']);
  });

  it.each(['offline', 'unfinished'] as const)(
    'goes on saying that its own sign-out is %s, whatever it hears first',
    async (reason) => {
      const [one, two] = [await world.started(), await world.started()];
      one['show']('ended', reason);
      hears(two);
      await until(() => two.phase === 'ended');
      await new Promise((done) => setTimeout(done, 300));
      expect(one.reason).toBe(reason);
    },
  );
});
