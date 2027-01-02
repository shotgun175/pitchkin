import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, AppPorts } from '../../../src/lib/app/app.svelte';
import { opened } from '../../../src/lib/app/links';
import { webLock } from '../../../src/lib/app/lock';
import { hasMarker, leftovers, PENDING, setMarker } from '../../../src/lib/app/wipe';
import { DexieStore } from '../../../src/lib/db/store';
import { OUTBOX_LOCK, SYNC_LOCK, type Reply } from '../../../src/lib/sync';
import { addBill, G, queued } from '../../node/sync/helpers/make';
import { ANA, BRUNO } from '../../node/sync/helpers/phone';
import { deleteDatabase, until } from '../db/names';
import { asks, problem, World } from './tab';

const SECOND = 1_000;
const MARK = `storage:${PENDING}`;
const SIGN_OUT = '/api/auth/signout';
/** A person who knows of all that would be lost. */
const SURE = { waiting: 9, blocked: 9 };

let world: World;
/** How often a page went to the start. */
let went = 0;
beforeEach(() => {
  localStorage.clear();
  went = 0;
  world = new World();
  world.home = () => (went += 1);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  vi.restoreAllMocks();
  localStorage.clear();
  for (const key of await caches.keys()) await caches.delete(key);
});

/** The requests to sign out. */
const outs = (): number => world.requests.filter(({ path }) => path === SIGN_OUT).length;
/** The server ends the session, as a sign-out does. */
const signsOut = ({ path }: { path: string }): Reply | null => {
  if (path !== SIGN_OUT) return null;
  if (world.session === null) return problem(401, 'signed_out');
  world.session = null;
  return { kind: 'ok', body: {} };
};
/** Bills typed without a network. */
async function typed(app: App, count: number): Promise<void> {
  await world.network(false);
  for (let n = 1; n <= count; n += 1) await app.create(addBill(n));
}

/** Lets localStorage take nothing, until the function that this gives is called. */
const full = (): (() => void) => {
  const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  return () => spy.mockRestore();
};

describe('a sign-out', () => {
  it('asks first when something was not sent, and does nothing', async () => {
    const app = await world.started();
    await typed(app, 3);
    const { length } = world.requests;
    expect(await app.signOut(null)).toEqual({ ask: { waiting: 3, blocked: 0 } });
    expect(app.phase).toBe('ready');
    expect(world.requests).toHaveLength(length);
    expect(hasMarker()).toBe(false);
  });

  it('counts all that would be lost, also what is on no screen', async () => {
    const app = await world.started();
    await world.network(false);
    await app.store.commit({
      outboxPut: [
        queued(addBill(1), 1, { reason: 'seat_cap' }),
        queued(addBill(2), 2, { reason: 'invalid' }),
      ],
    });
    expect(await app.signOut(null)).toEqual({ ask: { waiting: 0, blocked: 2 } });
    const by = { tag: null, account: null, seat: null };
    await app.store.commit({ outboxPut: [queued(addBill(3), 3, { by, reason: 'identity' })] });
    expect(await app.signOut(null)).toEqual({ ask: { waiting: 0, blocked: 3 } });
  });

  it('with the server leaves nothing, and goes to the start', async () => {
    world.before = signsOut;
    const app = await world.started();
    localStorage.setItem('other', '1');
    await caches.open('receipts');
    expect(await app.signOut(null)).toEqual({ ended: 'online' });
    expect(outs()).toBe(1);
    expect(went).toBe(1);
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('waits for a sign-in that is under way on the same page', async () => {
    const app = await world.started();
    let answer: (() => void) | undefined;
    const entering = app.enter(
      () =>
        new Promise<Awaited<ReturnType<ReturnType<typeof asks>>>>(
          (done) => (answer = () => void asks(world, BRUNO)().then(done)),
        ),
    );
    await until(() => answer !== undefined);
    await expect(app.signOut(SURE)).rejects.toThrow('not_ready');
    expect(hasMarker()).toBe(false);
    answer?.();
    await entering;
    expect(app).toMatchObject({ phase: 'ready', identity: BRUNO });
    expect(outs()).toBe(0);
  });

  it('holds the lock of the sync until everything is deleted, so that nobody comes in between', async () => {
    world.before = signsOut;
    const app = await world.started();
    const seen: unknown[] = [];
    const real = Storage.prototype.removeItem;
    // The storage is the last step, and the marker goes after it.
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
      seen.push([key, isTaken]);
      real.call(this, key);
    });
    let isTaken: unknown;
    vi.spyOn(CacheStorage.prototype, 'keys').mockImplementation(async () => {
      isTaken = await webLock.run(SYNC_LOCK, () => Promise.resolve('free'), { ifFree: true });
      return [];
    });
    await app.signOut(null);
    expect(seen).toEqual([[PENDING, 'taken']]);
  });

  it('sets the marker before the request, and holds the lock of the sync', async () => {
    const seen: unknown[] = [];
    const app = await world.started();
    world.before = async (r) => {
      if (r.path === SIGN_OUT)
        seen.push(
          hasMarker(),
          (await app.store.groups()).length,
          app.phase,
          await webLock.run(SYNC_LOCK, () => Promise.resolve(1), { ifFree: true }),
        );
      return signsOut(r);
    };
    await app.signOut(SURE);
    expect(seen).toEqual([true, 1, 'ending', 'taken']);
  });

  it('without a network empties the phone, keeps the marker and stays on the page', async () => {
    const app = await world.started();
    await typed(app, 1);
    expect(await app.signOut(SURE)).toEqual({ ended: 'offline' });
    expect(app).toMatchObject({ phase: 'ended', reason: 'offline' });
    expect(went).toBe(0);
    expect(await leftovers(world.name)).toEqual([MARK]);
  });

  it('leaves nothing of the person in the page that stays open', async () => {
    const [app, other] = [await world.started(), await world.started()];
    await typed(app, 1);
    await until(() => other.unsent.waiting === 1);
    opened.put({ kind: 'group', id: G, secret: 's'.repeat(22) });
    await app.signOut(SURE);
    await until(() => other.phase === 'ended');
    for (const each of [app, other]) {
      expect(each).toMatchObject({ phase: 'ended', identity: null, profile: null });
      expect(each.unsent).toMatchObject({ waiting: 0, blocked: 0, kept: 0 });
      expect(each['seen']).toBeNull();
    }
    expect(opened.link).toBeNull();
  });

  it('shows nothing of the person again when a look at the store ends late', async () => {
    const app = await world.started();
    await typed(app, 1);
    // What was read before the page ended.
    const late = await app['read']();
    await app.signOut(SURE);
    app['take'](late);
    expect(app).toMatchObject({ phase: 'ended', identity: null });
    expect(app['seen']).toBeNull();
  });

  it('is repeated once when the server is busy with another request of the phone', async () => {
    const app = await world.started();
    let busy = 1;
    world.before = (r) => (r.path === SIGN_OUT && busy-- > 0 ? problem(409, 'busy') : signsOut(r));
    expect(await app.signOut(SURE)).toEqual({ ended: 'online' });
    expect(outs()).toBe(2);
  });

  it('counts as made without a network when the server stays busy', async () => {
    const app = await world.started();
    world.before = (r) => (r.path === SIGN_OUT ? problem(409, 'busy') : null);
    expect(await app.signOut(SURE)).toEqual({ ended: 'offline' });
    expect(outs()).toBe(2);
    expect(hasMarker()).toBe(true);
  });

  it('keeps the marker when the database could not be deleted', async () => {
    world.before = signsOut;
    const app = await world.started();
    vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation(() => {
      throw new Error('no');
    });
    await app.signOut(SURE);
    expect(hasMarker()).toBe(true);
    vi.restoreAllMocks();
  });

  it('takes no more bills in the other tab once it has begun, so none is lost unsaid', async () => {
    const [one, two] = [await world.started(), await world.started()];
    await world.pass(5 * SECOND);
    let answer = (): void => undefined;
    world.before = (r) =>
      r.path === SIGN_OUT ? new Promise((done) => (answer = () => done(signsOut(r)))) : null;
    const out = one.signOut(null);
    await until(() => outs() === 1);
    await expect(two.create(addBill(1))).rejects.toThrow('signing_out');
    expect(await two.store.outbox()).toEqual([]);
    answer();
    expect(await out).toEqual({ ended: 'online' });
    await until(() => two.phase === 'ended');
    expect(two.lost).toBe(0);
  });

  /** Bills of a tab whose disk takes its time, until the function that this gives is called. */
  const slowly = (): (() => void) => {
    let go = (): void => undefined;
    const gate = new Promise<void>((done) => (go = done));
    const real = DexieStore.prototype.commit;
    vi.spyOn(DexieStore.prototype, 'commit').mockImplementationOnce(async function (
      this: DexieStore,
      c,
    ) {
      await gate;
      return real.call(this, c);
    });
    return go;
  };

  it('takes no more bills in the other tab either when the phone cannot store the marker', async () => {
    const [one, two] = [await world.started(), await world.started()];
    await world.pass(5 * SECOND);
    let answer = (): void => undefined;
    world.before = (r) =>
      r.path === SIGN_OUT
        ? new Promise((done) => (answer = () => done({ kind: 'ok', body: {} })))
        : null;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const out = one.signOut(null);
    await until(() => outs() === 1);
    await expect(two.create(addBill(1))).rejects.toThrow('signing_out');
    answer();
    expect(await out).toEqual({ ended: 'online' });
    await until(() => two.phase === 'ended');
    expect(two.lost).toBe(0);
  });

  it('ends in order in two tabs at the same moment, each with an error that the app knows', async () => {
    world.before = signsOut;
    const [one, two] = [await world.started(), await world.started()];
    await typed(one, 1);
    await until(() => two.unsent.waiting === 1);
    world.isOnline = true;
    const ends = await Promise.allSettled([one.signOut(SURE), two.signOut(SURE)]);
    const isDone = ({ status }: { status: string }): boolean => status === 'fulfilled';
    expect(ends.filter(isDone)).toMatchObject([{ value: { ended: 'online' } }]);
    expect(ends.filter((end) => !isDone(end))).toMatchObject([
      { reason: { name: 'AppError', message: 'signing_out' } },
    ]);
    await until(() => one.phase !== 'ready' && two.phase !== 'ready');
    expect(outs()).toBe(1);
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('asks again when more would be lost than the person knows, and does nothing', async () => {
    const [one, two] = [await world.started(), await world.started()];
    await typed(one, 1);
    const { length } = world.requests;
    const go = slowly();
    const kept = two.create(addBill(2));
    await until(() => vi.mocked(DexieStore.prototype.commit).mock.calls.length === 1);
    const out = one.signOut({ waiting: 1, blocked: 0 });
    await until(hasMarker);
    // A round of the other tab, and one that is opened now, wait to hear whether that is meant.
    world.isOnline = true;
    world.timers.clock.advance(60 * SECOND);
    const round = two.syncNow('change');
    const three = world.tab();
    const opening = three.start();
    go();
    await kept;
    expect(await out).toEqual({ ask: { waiting: 2, blocked: 0 } });
    expect(hasMarker()).toBe(false);
    await Promise.all([round, opening]);
    await world.pass(3 * SECOND);
    expect([one, two, three].map(({ phase }) => phase)).toEqual(['ready', 'ready', 'ready']);
    expect(outs()).toBe(0);
    expect(world.requests.length).toBeGreaterThan(length);
    expect([...world.server.landed.keys()].sort()).toEqual([addBill(1).id, addBill(2).id]);
  });

  it('counts anew also what cannot be sent, and goes on when it is no more than was said', async () => {
    const app = await world.started();
    await world.network(false);
    const item = queued(addBill(1), 1, { reason: 'seat_cap' });
    await app.store.commit({ outboxPut: [item] });
    expect(await app.signOut({ waiting: 0, blocked: 0 })).toEqual({
      ask: { waiting: 0, blocked: 1 },
    });
    // The one that waited was refused since: it is still one.
    expect(await app.signOut({ waiting: 1, blocked: 0 })).toEqual({ ended: 'offline' });
  });

  it('does nothing when the store cannot be read under the lock', async () => {
    const app = await world.started();
    let looks = 0;
    const real = DexieStore.prototype.read;
    vi.spyOn(DexieStore.prototype, 'read').mockImplementation(function (this: DexieStore, fn) {
      looks += 1;
      return looks === 2 ? Promise.reject(new Error('no')) : (real.call(this, fn) as never);
    });
    await expect(app.signOut(null)).rejects.toThrow('no');
    expect(hasMarker()).toBe(false);
    expect(app.phase).toBe('ready');
    expect(outs()).toBe(0);
  });

  it('is not begun over one that another tab began and did not finish', async () => {
    const app = await world.started();
    setMarker();
    await expect(app.signOut(SURE)).rejects.toThrow('signing_out');
    await expect(app.create(addBill(1))).rejects.toThrow('signing_out');
    expect(hasMarker()).toBe(true);
    expect(outs()).toBe(0);
  });

  it('is made by one tab at a time', async () => {
    const [one, two] = [await world.started(), await world.started()];
    await world.pass(5 * SECOND);
    world.before = signsOut;
    const ends = await Promise.allSettled([one.signOut(null), two.signOut(null)]);
    expect(ends.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(outs()).toBe(1);
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('says that it is not finished when the phone cannot even remember that', async () => {
    const app = await world.started();
    await typed(app, 1);
    full();
    expect(await app.signOut(SURE)).toEqual({ ended: 'unfinished' });
    expect(app).toMatchObject({ phase: 'ended', reason: 'unfinished' });
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('remembers it after the wipe, which makes room', async () => {
    const app = await world.started();
    let answer = (): void => undefined;
    world.before = ({ path }) =>
      path === SIGN_OUT ? new Promise((done) => (answer = () => done({ kind: 'offline' }))) : null;
    const hasRoom = full();
    const out = app.signOut(null);
    await until(() => outs() === 1);
    hasRoom();
    answer();
    expect(await out).toEqual({ ended: 'offline' });
    expect(await leftovers(world.name)).toEqual([MARK]);
  });

  it('with the server needs nothing to be remembered', async () => {
    world.before = signsOut;
    const app = await world.started();
    full();
    expect(await app.signOut(null)).toEqual({ ended: 'online' });
    expect(went).toBe(1);
  });

  it('is seen in the other tab, which ends and sends nothing more', async () => {
    const [one, two] = [await world.started(), await world.started()];
    await typed(one, 1);
    await until(() => two.unsent.waiting === 1);
    await one.signOut(SURE);
    await until(() => two.phase === 'ended');
    expect(two).toMatchObject({ reason: 'other_tab', lost: 1 });
    const { length } = world.requests;
    world.isOnline = true;
    window.dispatchEvent(new Event('online'));
    await two.syncNow('open');
    await expect(two.create(addBill(9))).rejects.toThrow('not_ready');
    await world.pass(60 * SECOND);
    expect(world.requests).toHaveLength(length);
    expect(await leftovers(world.name)).toEqual([MARK]);
    // Somebody who comes in a third tab does not wake it.
    const channel = new BroadcastChannel('pitchkin');
    channel.postMessage({ t: 'who' });
    channel.close();
    await new Promise((done) => setTimeout(done, 50));
    expect(two.phase).toBe('ended');
    expect(await leftovers(world.name)).toEqual([MARK]);
  });

  it('is over in the other tab as soon as that is told, before the database goes', async () => {
    const app = await world.started();
    // Each tab has a storage of this kind of its own, which no other can empty.
    sessionStorage.setItem('scroll', '1');
    const channel = new BroadcastChannel('pitchkin');
    channel.postMessage({ t: 'wipe', why: 'other_tab', mark: null });
    await until(() => app.phase === 'ended');
    expect(sessionStorage.length).toBe(0);
    expect(app.reason).toBe('other_tab');
    channel.close();
    await expect(app.store.groups()).rejects.toThrow();
  });

  it('goes on after five seconds when a round hangs, whose late answer writes nothing', async () => {
    const app = await world.started();
    let answer = (): void => undefined;
    world.before = (r) =>
      r.path === SIGN_OUT ? signsOut(r) : new Promise((done) => (answer = () => done(null)));
    void world.pass(31 * SECOND).catch(() => undefined);
    await until(
      async () =>
        (await navigator.locks.query()).held?.some(({ name }) => name === SYNC_LOCK) === true,
    );
    const waits: number[] = [];
    world.takes = (ms) => {
      waits.push(ms);
      return ms === 5_000 ? 50 : ms;
    };
    expect(await app.signOut(SURE)).toEqual({ ended: 'online' });
    expect(waits.filter((ms) => ms === 5_000).length).toBeGreaterThan(0);
    world.session = ANA;
    answer();
    await new Promise((done) => setTimeout(done, 200));
    expect(await leftovers(world.name)).toEqual([]);
    expect(app.phase).toBe('ending');
  });
});

describe('a sign-out that was not finished', () => {
  /** A phone whose app was stopped at a point of a sign-out that somebody was sure of. */
  const stops: [string, () => Promise<void>][] = [
    ['before the request', () => Promise.resolve()],
    ['after the request', () => Promise.resolve(void (world.session = null))],
    [
      'after the wipe',
      async () => {
        world.session = null;
        await new Promise<void>((done) => {
          indexedDB.deleteDatabase(world.name).onsuccess = () => done();
        });
      },
    ],
  ];

  it.each(stops)('is finished at the next start when the app was stopped %s', async (_what, go) => {
    await world.stop(await world.started());
    setMarker();
    await go();
    world.before = signsOut;
    const app = await world.started();
    expect(outs()).toBe(1);
    expect(hasMarker()).toBe(false);
    expect(app).toMatchObject({ phase: 'signed_out', pending: false });
    expect(await app.store.groups()).toEqual([]);
    expect(await app.store.outbox()).toEqual([]);
  });

  it('loads the page again once it is finished, and not while somebody would lose what they type', async () => {
    // The wipe has taken the service worker, which only a page that loads brings back.
    await world.stop(await world.started());
    let free = (): void => undefined;
    const ports = {
      reload: vi.fn(),
      upgrade: () => new Promise<void>((done) => (free = done)),
    };
    await world.stop(await world.started(ports));
    expect(ports.reload).not.toHaveBeenCalled();

    setMarker();
    world.before = signsOut;
    await world.started(ports);
    expect(hasMarker()).toBe(false);
    expect(ports.reload).not.toHaveBeenCalled();
    free();
    await until(() => ports.reload.mock.calls.length > 0);
    await world.pass(5 * SECOND);
    expect(ports.reload).toHaveBeenCalledOnce();
  });

  it('loads the page again only with a network, and at once when that is back', async () => {
    let free = (): void => undefined;
    const reload = vi.fn();
    const upgrade = (): Promise<void> => new Promise((done) => (free = done));
    setMarker();
    world.before = signsOut;
    await world.started({ reload, upgrade });
    await world.network(false);
    free();
    await world.pass(5 * SECOND);
    // The files of the app are gone, so the browser would show an error of its own.
    expect(reload).not.toHaveBeenCalled();
    const back = world.network(true);
    await until(() => {
      free();
      return reload.mock.calls.length > 0;
    });
    await back;
    await world.pass(5 * SECOND);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not load a page again that has ended meanwhile', async () => {
    let free = (): void => undefined;
    const reload = vi.fn();
    const upgrade = (): Promise<void> => new Promise((done) => (free = done));
    setMarker();
    world.before = signsOut;
    const app = await world.started({ reload, upgrade });
    // As another tab does that signs the phone out.
    await deleteDatabase(world.name);
    await until(() => app.phase === 'ended');
    free();
    await world.pass(5 * SECOND);
    expect(reload).not.toHaveBeenCalled();
  });

  it('that a tap finishes lets the tap have its answer before the page loads again', async () => {
    const reload = vi.fn();
    let held = 0;
    const ports: Partial<AppPorts> = {
      reload,
      hold: () => {
        held += 1;
        return () => void (held -= 1);
      },
      // It rests a moment after the last hold, as the real one does.
      upgrade: async () => {
        for (let free = 0; free < 5; free = held > 0 ? 0 : free + 1)
          await new Promise((done) => setTimeout(done, 50));
      },
    };
    setMarker();
    world.isOnline = false;
    const app = await world.started(ports);
    expect(app.pending).toBe(true);
    // The network is there again, and the tap comes before the browser says so.
    world.isOnline = true;
    let end = (): void => undefined;
    const slow = new Promise<void>((done) => (end = done));
    world.before = async (r) => {
      if (r.path === SIGN_OUT) await slow;
      return signsOut(r);
    };
    const finished = app.finishSignOut();
    await until(() => outs() > 0);
    expect(held).toBe(1);
    end();
    expect(await finished).toBe(true);
    let loads = -1;
    await app.enter(async () => {
      await new Promise((done) => setTimeout(done, 400));
      loads = reload.mock.calls.length;
      return asks(world, BRUNO)();
    });
    // By the time of the answer.
    expect(loads).toBe(0);
    await until(() => reload.mock.calls.length > 0);
    expect(app).toMatchObject({ phase: 'ready', identity: BRUNO });
    expect(held).toBe(0);
  });

  it('waits for the network, and until then nothing is stored or synced and nobody comes in', async () => {
    await world.stop(await world.started());
    setMarker();
    world.isOnline = false;
    const { length } = world.syncs;
    const app = await world.started();
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'offline', pending: true });
    const ask = vi.fn(asks(world, BRUNO));
    expect(await app.enter(ask)).toEqual({ ok: false, code: 'signing_out' });
    expect(ask).not.toHaveBeenCalled();
    await world.pass(120 * SECOND);
    expect(world.syncs).toHaveLength(length);
    expect(await leftovers(world.name)).toEqual([MARK]);

    world.before = signsOut;
    await world.network(true);
    await until(() => !app.pending);
    expect(hasMarker()).toBe(false);
    await app.enter(asks(world, BRUNO));
    expect(app).toMatchObject({ phase: 'ready', identity: BRUNO });
    await world.quiet();
    await until(async () => (await app.store.groups()).length === 1);
    // It is a new connection, which lets go when the phone is signed out in another tab.
    await new Promise<void>((done) => {
      indexedDB.deleteDatabase(world.name).onsuccess = () => done();
    });
    expect(app.phase).toBe('ended');
  });

  describe('is finished for a screen that asks for it', () => {
    /** What a sign-up keeps between its steps. */
    const works = async (app: App): Promise<void> => {
      await app.settings.update(() => ({ theme: 'dark' }));
      expect((await app.settings.all()).theme).toBe('dark');
      expect(await app.signup.get(world.timers.clock.now())).toBeNull();
    };

    it('once the server can be reached, and then the stores work', async () => {
      await world.stop(await world.started());
      setMarker();
      world.isOnline = false;
      const app = await world.started();
      expect(await app.finishSignOut()).toBe(false);
      expect(hasMarker()).toBe(true);
      expect(app).toMatchObject({ phase: 'signed_out', reason: 'offline', pending: true });

      // The network is back, and no event has said so.
      world.isOnline = true;
      world.before = signsOut;
      const { length } = world.requests;
      const opens = vi.spyOn(indexedDB, 'open');
      expect(await Promise.all([app.finishSignOut(), app.finishSignOut()])).toEqual([true, true]);
      // One connection is made anew, not one for each, of which nobody would close the first.
      expect(opens.mock.calls.filter(([name]) => name === world.name)).toHaveLength(1);
      expect(world.requests.slice(length).filter(({ path }) => path === SIGN_OUT)).toHaveLength(1);
      expect(hasMarker()).toBe(false);
      expect(app.pending).toBe(false);
      await works(app);
      await app.enter(asks(world, BRUNO));
      expect(app).toMatchObject({ phase: 'ready', identity: BRUNO });
      await works(app);
    });

    it('also while the start is at it', async () => {
      await world.stop(await world.started());
      setMarker();
      world.before = signsOut;
      const app = world.tab();
      const start = app.start();
      expect(await app.finishSignOut()).toBe(true);
      expect(hasMarker()).toBe(false);
      await works(app);
      await start;
    });

    it('without a request or a lock when none waits', async () => {
      const app = await world.started();
      const { length } = world.requests;
      const locks = vi.spyOn(navigator.locks, 'request');
      expect(await app.finishSignOut()).toBe(true);
      expect(locks).not.toHaveBeenCalled();
      expect(world.requests).toHaveLength(length);
      await works(app);
    });
  });

  it('is finished by the next sign-in when the server can be reached by then', async () => {
    setMarker();
    world.isOnline = false;
    const app = await world.started();
    expect(app.pending).toBe(true);
    world.requests.length = 0;
    world.isOnline = true;
    world.before = signsOut;
    expect(await app.enter(asks(world, BRUNO))).toMatchObject({ ok: true });
    expect(app).toMatchObject({ phase: 'ready', identity: BRUNO, pending: false });
    expect(outs()).toBe(1);
  });

  it('is tried again every minute, and says so when the phone cannot store anything after it', async () => {
    setMarker();
    world.before = (r) => (r.path === SIGN_OUT ? problem(503, 'maintenance') : null);
    const app = await world.started();
    expect(app.pending).toBe(true);
    world.before = signsOut;
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError');
    });
    await world.pass(61 * SECOND);
    await until(() => app.phase === 'broken');
    expect(app.reason).toBe('storage');
    expect(hasMarker()).toBe(false);
  });

  it('says that another tab holds the database, and not that there is no network', async () => {
    await world.stop(await world.started());
    const held = await new Promise<IDBDatabase>((done) => {
      const request = indexedDB.open(world.name);
      request.onsuccess = () => done(request.result);
    });
    setMarker();
    world.before = signsOut;
    world.takes = (ms) => ms / 6;
    const app = await world.started();
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'other_tab', pending: true });
    held.close();
    await world.network(true);
    await until(() => !app.pending);
    expect(app).toMatchObject({ phase: 'signed_out', reason: null });
  });

  it('is left to the tab that is at it, and only waits while that one works', async () => {
    await world.stop(await world.started());
    setMarker();
    let letGo = (): void => undefined;
    void webLock.run(SYNC_LOCK, () => new Promise<void>((done) => (letGo = done)));
    world.takes = (ms) => (ms === 40_000 ? 50 : ms);
    const app = world.tab();
    world.requests.length = 0;
    await app.start();
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'other_tab', pending: true });
    // Somebody may have signed in there meanwhile, whose session and database these are.
    expect(world.requests).toEqual([]);
    expect(await leftovers(world.name)).toEqual([`database:${world.name}`, MARK]);
    letGo();
  });

  it('is tried again once a minute, however often the person looks, and not while nobody does', async () => {
    setMarker();
    world.before = (r) => (r.path === SIGN_OUT ? problem(503, 'maintenance') : null);
    const app = await world.started();
    for (let n = 0; n < 4; n += 1) {
      const from = outs();
      await world.show(false);
      expect(world.timers.count).toBe(0);
      await world.show(true);
      await until(() => outs() === from + 1 && world.timers.count === 1);
    }
    // Nor however often the network comes back.
    for (let n = 0; n < 3; n += 1) {
      const from = outs();
      await world.network(true);
      await until(() => outs() === from + 1 && app['pendingOut']['resuming'] === null);
    }
    expect(world.timers.count).toBe(1);
    const seen = outs();
    for (let n = 1; n <= 3; n += 1) {
      await world.pass(61 * SECOND);
      await until(() => outs() === seen + n && world.timers.count === 1);
    }
    // It is hidden while an attempt is under way.
    let answer = (): void => undefined;
    world.before = () => new Promise((done) => (answer = () => done(problem(503, 'maintenance'))));
    const look = (isVisible: boolean): void => {
      // The attempt holds the lock of the sync, so nothing here waits for quiet.
      world.isVisible = isVisible;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    look(true);
    await until(() => outs() === seen + 4);
    look(false);
    answer();
    await until(() => app['pendingOut']['resuming'] === null);
    expect(world.timers.count).toBe(0);
    expect(app.pending).toBe(true);
    world.before = signsOut;
    await world.show(true);
    await until(() => !app.pending);
  });

  it('is finished once by two tabs, and never ends the session of whoever came after it', async () => {
    setMarker();
    world.before = signsOut;
    const tabs = await Promise.all([world.started(), world.started()]);
    expect(outs()).toBe(1);
    // The first one's word to the others is not for a tab that has nothing open yet.
    await world.pass(3 * SECOND);
    expect(tabs.map(({ phase }) => phase)).toEqual(['signed_out', 'signed_out']);
  });

  it('ends a tab that comes to its next round', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    setMarker();
    const { length } = world.requests;
    await world.pass(31 * SECOND);
    expect(app).toMatchObject({ phase: 'ended', reason: 'other_tab' });
    expect(world.requests).toHaveLength(length);
  });
});

describe('a sign-out that could not delete everything', () => {
  /** A worker that is there, and whose parts refuse to go. */
  const worker = (refuses: 'unregister' | 'unsubscribe'): void => {
    const no = (): Promise<never> => Promise.reject(new Error('no'));
    const yes = (): Promise<true> => Promise.resolve(true);
    const subscription = { unsubscribe: refuses === 'unsubscribe' ? no : yes };
    const registration = {
      scope: `${location.origin}/`,
      getNotifications: () => Promise.resolve([]),
      pushManager: {
        getSubscription: () => Promise.resolve(refuses === 'unsubscribe' ? subscription : null),
      },
      unregister: refuses === 'unregister' ? no : yes,
    } as unknown as ServiceWorkerRegistration;
    vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockResolvedValue([registration]);
  };
  const refusals: [string, () => void][] = [
    ['push', () => worker('unsubscribe')],
    ['caches', () => vi.spyOn(CacheStorage.prototype, 'delete').mockRejectedValue(new Error('no'))],
    ['worker', () => worker('unregister')],
    [
      'storage',
      () => {
        const real = Storage.prototype.removeItem;
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
          if (key === 'other') throw new Error('no');
          real.call(this, key);
        });
      },
    ],
  ];

  it.each(refusals)('stays to be finished when %s failed, and says which', async (step, refuse) => {
    world.before = signsOut;
    const app = await world.started();
    localStorage.setItem('other', '1');
    await caches.open('receipts');
    refuse();
    const said = vi.spyOn(console, 'warn');
    expect(await app.signOut(null)).toEqual({ ended: 'online' });
    expect(hasMarker()).toBe(true);
    expect(said.mock.calls.map(([event]) => event as unknown)).toEqual([`wipe_failed_${step}`]);
    await world.stop(app);
    const next = await world.started();
    expect(next).toMatchObject({ phase: 'signed_out', reason: 'other_tab', pending: true });

    vi.restoreAllMocks();
    await world.pass(61 * SECOND);
    await until(() => !next.pending);
    expect(hasMarker()).toBe(false);
    expect(await caches.keys()).toEqual([]);
    expect(localStorage.getItem('other')).toBeNull();
  });

  it('locks nobody out where the browser has nothing to delete and only refuses to look', async () => {
    world.before = signsOut;
    const app = await world.started();
    const no = (): never => {
      throw new DOMException('no', 'SecurityError');
    };
    vi.spyOn(CacheStorage.prototype, 'keys').mockImplementation(no);
    vi.spyOn(navigator.serviceWorker, 'getRegistrations').mockImplementation(no);
    await app.signOut(null);
    vi.restoreAllMocks();
    expect(hasMarker()).toBe(false);
  });

  it('says so when the phone cannot remember that something is left', async () => {
    world.before = signsOut;
    const app = await world.started();
    await caches.open('receipts');
    vi.spyOn(CacheStorage.prototype, 'delete').mockRejectedValue(new Error('no'));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(await app.signOut(null)).toEqual({ ended: 'unfinished' });
    expect(went).toBe(0);
  });

  it.each(['before the phone is emptied', 'while the server answers'])(
    'is finished at the next start though a screen reads the settings %s',
    async (when) => {
      setMarker();
      const app = world.tab();
      const reads = (): Promise<unknown> => app.settings.all().catch(() => undefined);
      world.before = async (r) => {
        if (r.path !== SIGN_OUT) return null;
        if (when === 'while the server answers') await reads();
        // The browser empties itself when it gets this answer.
        await deleteDatabase(world.name);
        return signsOut(r);
      };
      const first = when === 'before the phone is emptied' ? reads() : null;
      await app.start();
      await first;
      await world.quiet();
      expect([app.phase, app.reason, app.pending]).toEqual(['signed_out', null, false]);
      expect(await app.settings.all()).toMatchObject({ language: 'auto' });
      expect(hasMarker()).toBe(false);
    },
  );

  it.each(['while the first one is at it', 'as both of them begin'])(
    'is finished for two tabs though a screen of the second reads the settings %s',
    async (when) => {
      setMarker();
      const [one, two] = [world.tab(), world.tab()];
      const reads = (): Promise<unknown> => two.settings.all().catch(() => undefined);
      let read = false;
      world.before = async (r) => {
        if (r.path !== SIGN_OUT) return null;
        if (!read) await reads();
        read = true;
        await deleteDatabase(world.name);
        return signsOut(r);
      };
      const starts = [one.start(), two.start()];
      if (when === 'as both of them begin') {
        read = true;
        await reads();
      }
      await Promise.all(starts);
      await world.quiet();
      await world.pass(3 * SECOND);
      expect([one, two].map(({ phase, reason }) => [phase, reason])).toEqual([
        ['signed_out', null],
        ['signed_out', null],
      ]);
      expect(await two.settings.all()).toMatchObject({ language: 'auto' });
    },
  );

  it('is no matter for a screen that reads the settings while another tab empties the phone', async () => {
    setMarker();
    world.before = signsOut;
    // The start waits for its turn at the queue before it looks at the marker again.
    let letGo = (): void => undefined;
    const held = webLock.run(OUTBOX_LOCK, () => new Promise<void>((done) => (letGo = done)));
    const app = world.tab();
    const start = app.start();
    await until(async () => ((await navigator.locks.query()).pending ?? []).length > 0);
    await app.settings.all().catch(() => undefined);
    await deleteDatabase(world.name);
    letGo();
    await Promise.all([held, start]);
    await world.quiet();
    expect([app.phase, app.reason, app.pending]).toEqual(['signed_out', null, false]);
    expect(await app.settings.all()).toMatchObject({ language: 'auto' });
  });

  it('opens nothing on a page that is closed while it finishes', async () => {
    setMarker();
    const app = world.tab();
    world.before = async (r) => {
      if (r.path === SIGN_OUT) app.close();
      return signsOut(r);
    };
    await app.start();
    await world.quiet();
    expect(hasMarker()).toBe(false);
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain(world.name);
  });

  it.each(['', ' and had no room to remember it before the wipe'])(
    'is finished at the next start also when the phone was signed out from elsewhere%s',
    async (more) => {
      const app = await world.started();
      await caches.open('receipts');
      world.before = () => problem(401, 'device_revoked');
      const hasRoom = more === '' ? null : full();
      vi.spyOn(CacheStorage.prototype, 'delete').mockImplementation(() => {
        hasRoom?.();
        return Promise.reject(new Error('no'));
      });
      await world.pass(31 * SECOND);
      await until(() => app.phase === 'ended');
      expect(hasMarker()).toBe(true);
      vi.restoreAllMocks();
      await world.stop(app);
      world.before = () => problem(401, 'signed_out');
      const next = await world.started();
      expect(next).toMatchObject({ phase: 'signed_out', pending: false });
      expect(await leftovers(world.name)).toEqual([`database:${world.name}`]);
    },
  );
});

describe('a phone that was signed out from elsewhere', () => {
  it('is emptied without a request, and says how much was lost', async () => {
    const app = await world.started();
    await caches.open('receipts');
    await typed(app, 2);
    world.before = () => problem(401, 'device_revoked');
    await world.network(true);
    await world.pass(3 * SECOND);
    await until(() => app.phase === 'ended');
    expect(app).toMatchObject({ reason: 'revoked', lost: 2 });
    expect(outs()).toBe(0);
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('is emptied the same when the browser cleared everything with the answer', async () => {
    const app = await world.started();
    await typed(app, 2);
    world.before = async () => {
      await new Promise<void>((done) => {
        indexedDB.deleteDatabase(world.name).onsuccess = () => done();
      });
      return problem(401, 'device_revoked');
    };
    await world.network(true);
    await world.pass(3 * SECOND);
    await until(() => app.phase === 'ended' && app.reason === 'revoked');
    expect(app.lost).toBe(2);
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('counts what was typed while the round was under way that heard of it', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    let goOn = (): void => undefined;
    world.before = () => new Promise((done) => (goOn = () => done(null)));
    await app.create(addBill(1));
    await until(() => world.sent.length === 1);
    await app.create(addBill(2));
    await app.create(addBill(3));
    // The same round sends these two next, and the browser empties its storage with the answer to that.
    world.before = async () => {
      await new Promise<void>((done) => {
        indexedDB.deleteDatabase(world.name).onsuccess = () => done();
      });
      return problem(401, 'device_revoked');
    };
    goOn();
    await until(() => app.phase === 'ended' && app.reason === 'revoked');
    expect(world.server.landed.has(addBill(1).id)).toBe(true);
    expect(app.lost).toBe(2);
  });

  it('counts what waited also when another request heard of it during a round', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    let answer = (): void => undefined;
    world.before = () => new Promise((done) => (answer = () => done({ kind: 'ended' })));
    await app.create(addBill(1));
    await until(() => world.sent.length === 1);
    app['heed'](problem(401, 'device_revoked'), app['signIns'], app.identity?.tag ?? null);
    answer();
    await until(() => app.phase === 'ended');
    expect([app.reason, app.lost]).toEqual(['revoked', 1]);
  });

  it('is not emptied by a late answer once somebody has signed in again', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    let answer = (): void => undefined;
    world.before = () =>
      new Promise((done) => (answer = () => done(problem(401, 'device_revoked'))));
    await app.create(addBill(1));
    await until(() => world.sent.length === 1);
    const channel = new BroadcastChannel('pitchkin');
    channel.postMessage({ t: 'who' });
    await until(() => app['signIns'] === 1);
    channel.close();
    world.before = () => null;
    answer();
    await world.pass(3 * SECOND);
    expect(app).toMatchObject({ phase: 'ready', identity: ANA });
    expect(world.server.landed.has(addBill(1).id)).toBe(true);
  });

  it('hears it from a change too', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    world.before = () => problem(401, 'device_revoked');
    const op = { ...addBill(1), b: 1 } as ReturnType<typeof addBill>;
    expect(await app.change(op)).toEqual({ ok: false, why: 'later' });
    expect(app).toMatchObject({ phase: 'ended', reason: 'revoked', lost: 0 });
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('ends the other tab as well, which says the same of it', async () => {
    const [one, two] = [await world.started(), await world.started()];
    await typed(one, 2);
    await until(() => two.unsent.waiting === 2);
    world.before = () => problem(401, 'device_revoked');
    await world.network(true);
    await world.pass(3 * SECOND);
    await until(() => one.phase === 'ended' && two.phase === 'ended');
    await until(() => two.reason === 'revoked');
    expect([one, two].map(({ reason, lost }) => [reason, lost])).toEqual([
      ['revoked', 2],
      ['revoked', 2],
    ]);
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('is told in the other tab also when its copy was empty before it heard why', async () => {
    const app = await world.started();
    await typed(app, 2);
    // As the round of the other tab leaves it when it hears that the phone was signed out.
    await app.store.commit({ wipe: 'all' });
    await until(() => app.identity === null);
    await new Promise<void>((done) => {
      indexedDB.deleteDatabase(world.name).onsuccess = () => done();
    });
    expect(app).toMatchObject({ phase: 'ended', reason: 'emptied', lost: 2 });
    const channel = new BroadcastChannel('pitchkin');
    channel.postMessage({ t: 'wipe', why: 'revoked', mark: null });
    await until(() => app.reason === 'revoked');
    channel.close();
    expect(app.lost).toBe(2);
  });
});

describe('a phone whose storage the browser emptied', () => {
  it('says so, and how much was lost', async () => {
    const app = await world.started();
    await typed(app, 2);
    await new Promise<void>((done) => {
      indexedDB.deleteDatabase(world.name).onsuccess = () => done();
    });
    expect(app).toMatchObject({ phase: 'ended', reason: 'emptied', lost: 2 });
  });

  it('does not count what was sent or taken back before', async () => {
    const app = await world.started();
    await typed(app, 2);
    await app.remove(addBill(2).id);
    await world.network(true);
    await world.pass(3 * SECOND);
    world.session = null;
    await world.pass(31 * SECOND);
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'expired' });
    await new Promise<void>((done) => {
      indexedDB.deleteDatabase(world.name).onsuccess = () => done();
    });
    expect(app).toMatchObject({ reason: 'emptied', lost: 0 });
  });
});

describe('a session that ran out', () => {
  it('takes the pictures of receipts with it, and nothing else that is not of the groups', async () => {
    const app = await world.started();
    await caches.open('receipts');
    await caches.open('app-1');
    await app.settings.set({ theme: 'dark' });
    world.session = null;
    await world.pass(31 * SECOND);
    expect(app.phase).toBe('signed_out');
    await until(async () => (await caches.keys()).length === 1);
    expect(await caches.keys()).toEqual(['app-1']);
    expect((await app.settings.all()).theme).toBe('dark');
    expect(await new DexieStore(app.store['db']).group(G)).toBeNull();
  });
});
