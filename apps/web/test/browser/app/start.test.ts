import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { App } from '../../../src/lib/app/app.svelte';
import { leftovers } from '../../../src/lib/app/wipe';
import { PitchkinDb } from '../../../src/lib/db/schema';
import { DexieStore } from '../../../src/lib/db/store';
import { i18n } from '../../../src/lib/i18n/index.svelte';
import type { Reply } from '../../../src/lib/sync';
import { addBill, G, uuid } from '../../node/sync/helpers/make';
import { addShared, ANA } from '../../node/sync/helpers/phone';
import { until } from '../db/names';
import GroupsHost from '../fixtures/GroupsHost.svelte';
import { asks, edit, MOM, problem, World, syncsGet } from './tab';

const SECOND = 1_000;

let world: World;
beforeEach(() => {
  world = new World();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  vi.restoreAllMocks();
});

describe('the start', () => {
  it('shows what is on the phone at once, before the server has answered', async () => {
    await world.stop(await world.started());
    world.requests.length = 0;
    world.timers.clock.advance(5 * SECOND);
    let answer: (reply: Reply | null) => void = () => undefined;
    world.before = () => new Promise((done) => (answer = done));
    const app = world.tab();
    await app.start();
    expect(app.phase).toBe('ready');
    expect(app.identity).toEqual(ANA);
    await until(() => world.requests.length === 1);
    answer(null);
    await world.quiet();
    expect(app.last?.status).toBe('done');
  });

  it('is ready on a phone that has only a cookie, as after it was installed', async () => {
    const app = await world.started();
    expect(app).toMatchObject({ phase: 'ready', reason: null, identity: ANA });
    expect((await app.store.groups()).map(({ id }) => id)).toEqual([G]);
  });

  it.each<[string, () => void, string | null]>([
    ['the server knows nobody', () => (world.session = null), null],
    ['there is no network', () => (world.isOnline = false), 'offline'],
    ['the network answers nothing', () => (world.before = () => ({ kind: 'offline' })), 'offline'],
    ['the server is closed', () => (world.before = syncsGet(problem(503, 'maintenance'))), null],
  ])('is signed out on an empty phone when %s', async (_what, set, reason) => {
    set();
    expect(await world.started()).toMatchObject({ phase: 'signed_out', reason });
  });

  it('says that the session ran out, also after a restart, while something waits', async () => {
    const app = await world.started();
    world.isOnline = false;
    await app.create(addBill(1));
    world.isOnline = true;
    world.session = null;
    await world.pass(31 * SECOND);
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'expired' });
    await world.stop(app);
    for (const isOnline of [true, false]) {
      world.isOnline = isOnline;
      const next = await world.started();
      expect(next).toMatchObject({ phase: 'signed_out', reason: 'expired' });
      expect(next.unsent).toMatchObject({ waiting: 0, kept: 1, keptGuest: 0 });
      await world.stop(next);
    }
  });

  it('is broken when there is no database to be had', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError');
    });
    const app = world.tab();
    await app.start();
    expect(app).toMatchObject({ phase: 'broken', reason: 'storage', stranded: null });
    expect(world.requests).toEqual([]);
  });

  it('is broken, and says that changes are still here, when it cannot open its database', async () => {
    const before = await world.started();
    await world.network(false);
    for (let n = 1; n <= 2; n += 1) await before.create(addBill(n));
    await world.stop(before);
    vi.spyOn(PitchkinDb.prototype, 'open').mockRejectedValue(new Error('no'));
    const app = world.tab();
    await app.start();
    expect(app).toMatchObject({ phase: 'broken', reason: 'storage', stranded: 2 });
  });

  it('is broken, and asks nothing, in a browser without locks', async () => {
    const before = await world.started();
    await world.network(false);
    await before.create(addBill(1));
    await world.stop(before);
    world.requests.length = 0;
    const app = world.tab();
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    try {
      await app.start();
      window.dispatchEvent(new Event('online'));
      await expect(app.create(addBill(2))).rejects.toThrow('not_ready');
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
    expect(app).toMatchObject({ phase: 'broken', reason: 'locks', stranded: 1 });
    expect(world.requests).toEqual([]);
  });

  it('ends for good when the database is deleted', async () => {
    const app = await world.started();
    await new Promise<void>((done) => {
      indexedDB.deleteDatabase(world.name).onsuccess = () => done();
    });
    expect(app.phase).toBe('ended');
    const { length } = world.requests;
    await world.pass(120 * SECOND);
    await world.network(true);
    expect(world.requests).toHaveLength(length);
    await expect(app.create(addBill(1))).rejects.toThrow('not_ready');
    expect((await indexedDB.databases()).map(({ name }) => name)).not.toContain(world.name);
  });
});

describe('a phone with a cookie and an empty store', () => {
  const isLoad = (path: string): boolean => path.endsWith('/bootstrap');
  /** Holds the first load of a group back, which every other one waits for, until it is let go. */
  function holdLoad(): { letGo: (reply: Reply | null) => void; isHeld: () => boolean } {
    let letGo: (reply: Reply | null) => void = () => undefined;
    let isHeld = false;
    const answer = new Promise<Reply | null>((done) => (letGo = done));
    world.before = ({ path }) => {
      if (!isLoad(path) || isHeld) return null;
      isHeld = true;
      return answer;
    };
    return { letGo: (reply) => letGo(reply), isHeld: () => isHeld };
  }
  /** Waits a moment, in which nothing should happen. */
  const moment = (): Promise<void> => new Promise((done) => setTimeout(done, 200));

  it('shows the groups by the first answer, though the rest of the round hangs', async () => {
    await i18n.use('en');
    for (let n = 2; n <= 6; n += 1) addShared(world.server, uuid('group', n));
    const { letGo, isHeld } = holdLoad();
    const app = world.tab();
    await render(GroupsHost, { app });
    void app.start();
    await until(isHeld);
    await expect.poll(() => document.querySelectorAll('main li a').length).toBe(6);
    expect(document.querySelector('main li a')?.textContent).toContain('Book club');
    expect(document.querySelectorAll('nav a').length).toBeGreaterThan(0);
    // The round has not ended, so nobody says yet that something was tried.
    expect(app).toMatchObject({ phase: 'ready', identity: ANA, tried: false, heard: 0 });
    letGo(null);
    await world.quiet();
    expect(app).toMatchObject({ phase: 'ready', tried: true, heard: 1 });
    expect((await app.store.groups()).filter(({ loading }) => loading)).toEqual([]);
  });

  it('shows them also when it was opened without a network', async () => {
    world.isOnline = false;
    const app = await world.started();
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'offline' });
    const { letGo, isHeld } = holdLoad();
    world.isOnline = true;
    window.dispatchEvent(new Event('online'));
    await until(isHeld);
    await expect.poll(() => app.phase).toBe('ready');
    expect(app).toMatchObject({ reason: null, identity: ANA });
    letGo(null);
    await world.quiet();
    expect(app.phase).toBe('ready');
  });

  it('is emptied when the next answer says that it was signed out from elsewhere', async () => {
    const { letGo, isHeld } = holdLoad();
    const app = world.tab();
    void app.start();
    await until(isHeld);
    await expect.poll(() => app.phase).toBe('ready');
    letGo(problem(401, 'device_revoked'));
    await until(() => app.phase === 'ended');
    expect(app.reason).toBe('revoked');
    expect(await leftovers(world.name)).toEqual([]);
  });

  it('says that the session ran out when the next answer says that', async () => {
    const { letGo, isHeld } = holdLoad();
    const app = world.tab();
    void app.start();
    await until(isHeld);
    await expect.poll(() => app.phase).toBe('ready');
    world.session = null;
    letGo(problem(401, 'signed_out'));
    await world.quiet();
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'expired', identity: null });
  });

  it('says that nobody is here only when no round is under way that may know better', async () => {
    const app = await world.started();
    let letGo: () => void = () => undefined;
    world.before = ({ path }) =>
      path === '/api/sync' ? new Promise((done) => (letGo = () => done(null))) : null;
    const { length } = world.requests;
    world.timers.clock.advance(60 * SECOND);
    void app.syncNow('push');
    await until(() => world.requests.length > length);
    // Another tab has emptied the store, as after an answer that this one has not heard yet.
    const db = new PitchkinDb(world.name);
    await new DexieStore(db).commit({ meta: { identity: null } });
    db.close();
    await expect.poll(() => app.identity).toBeNull();
    await moment();
    expect(app).toMatchObject({ phase: 'ready', reason: null });
    world.before = () => null;
    letGo();
    await world.quiet();
    expect(app).toMatchObject({ phase: 'ready', identity: ANA });
  });

  it('shows nothing of the cookie while somebody else is coming in', async () => {
    const { letGo, isHeld } = holdLoad();
    let answer: () => void = () => undefined;
    const isFirst = world.before;
    world.before = (r) =>
      r.path === '/api/sync' && r === world.requests[0]
        ? new Promise((done) => (answer = () => done(null)))
        : isFirst(r);
    const app = world.tab();
    void app.start();
    await until(() => world.requests.length === 1);
    const phases: string[] = [];
    const entering = app.enter(() => {
      phases.push(app.phase);
      return asks(world, MOM)();
    });
    answer();
    await until(isHeld);
    await moment();
    phases.push(app.phase);
    letGo(null);
    await entering;
    await world.quiet();
    expect(phases).toEqual(['booting', 'booting']);
    expect(app).toMatchObject({ phase: 'ready', identity: MOM });
  });
});

describe('a round', () => {
  it('that the disk takes nothing of is not repeated at once', async () => {
    const app = await world.started();
    const { length } = world.requests;
    const commit = vi
      .spyOn(DexieStore.prototype, 'commit')
      .mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    await world.pass(31 * SECOND);
    expect(app.full).toBe(true);
    expect(world.requests).toHaveLength(length + 1);
    await world.pass(28 * SECOND);
    expect(world.requests).toHaveLength(length + 1);
    commit.mockRestore();
    await world.pass(31 * SECOND);
    expect(app.full).toBe(false);
    expect(app.phase).toBe('ready');
  });

  it('is made as usual again once a clock that ran ahead is set right', async () => {
    const app = await world.started();
    world.timers.clock.advance(5 * 3_600 * SECOND);
    await app.syncNow('change');
    await world.quiet();
    world.timers.clock.advance(-5 * 3_600 * SECOND);
    await app.create(addBill(1));
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([uuid('op', 1)]);
  });

  it('that leaves something is made again every 30 seconds and no sooner', async () => {
    const app = await world.started();
    world.server.broken.group = G;
    const { length } = world.syncs;
    const rounds = vi.spyOn(app as unknown as { round(): Promise<string> }, 'round');
    await world.pass(300 * SECOND);
    expect(rounds.mock.calls.length).toBeLessThanOrEqual(10);
    expect(rounds.mock.calls.length).toBeGreaterThan(0);
    expect(world.syncs.length).toBeGreaterThan(length);
    expect(app).toMatchObject({ phase: 'ready', last: { status: 'waiting' } });
  });

  it('is asked once a minute at most on a phone that nobody is signed in on', async () => {
    world.session = null;
    const app = await world.started();
    await world.pass(300 * SECOND);
    await world.network(true);
    expect(world.requests).toHaveLength(1);
    world.session = ANA;
    await world.show(false);
    await world.show(true);
    await until(() => app.phase === 'ready');
  });

  it('starts when the service worker says that a push came', async () => {
    await world.started();
    await world.pass(5 * SECOND);
    const say = (data: unknown): boolean =>
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data }));
    const before = world.requests.length;
    for (const data of [null, 'pushed', { t: 'open', path: '/' }]) say(data);
    await world.pass(5 * SECOND);
    expect(world.requests).toHaveLength(before);
    say({ t: 'pushed' });
    await until(() => world.requests.length === before + 1);
  });

  it('of an app that is too old asks for the new one', async () => {
    const forceUpdate = vi.fn(() => Promise.resolve());
    world.server.config = { ...world.server.config, min_version: '2.0.0' };
    const app = await world.started({ forceUpdate });
    await world.pass(120 * SECOND);
    expect(app.last?.status).toBe('refresh');
    expect(forceUpdate).toHaveBeenCalled();
  });

  it('is not needed to learn that the app is too old: a single change does as well', async () => {
    const forceUpdate = vi.fn(() => Promise.resolve());
    const app = await world.started({ forceUpdate });
    await world.pass(5 * SECOND);
    world.server.config = { ...world.server.config, min_version: '2.0.0' };
    expect((await app.change(edit(1, 20))).ok).toBe(false);
    expect(app.last?.status).toBe('refresh');
    expect(forceUpdate).toHaveBeenCalled();
  });

  it('while the server is closed leaves everything usable', async () => {
    const app = await world.started();
    world.before = syncsGet(problem(503, 'maintenance', { retryAfter: 60 }));
    await world.pass(31 * SECOND);
    expect(app).toMatchObject({ phase: 'ready', last: { status: 'maintenance' } });
    await app.create(addBill(1));
    expect(app.unsent.waiting).toBe(1);
  });

  it('that finds the session over empties the phone but for what waits', async () => {
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1));
    world.session = null;
    await world.network(true);
    await world.pass(3 * SECOND);
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'expired', identity: null });
    expect(await app.store.groups()).toEqual([]);
    expect(app.unsent).toMatchObject({ waiting: 0, kept: 1 });
    await expect(app.create(addBill(2))).rejects.toThrow('not_ready');
  });

  it('in one tab that finds the session over is seen in the other', async () => {
    const [one, two] = [await world.started(), await world.started()];
    world.session = null;
    await world.pass(31 * SECOND);
    await until(() => one.phase === 'signed_out' && two.phase === 'signed_out');
    expect([one.reason, two.reason]).toEqual(['expired', 'expired']);
  });
});

describe('a request of the running app', () => {
  it('ends after half a minute, when a network takes it and never answers', async () => {
    const HALF_A_MINUTE = 30_000;
    const ends: (() => void)[] = [];
    const { setTimeout: later } = window;
    vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms !== HALF_A_MINUTE) return later(fn, ms);
      ends.push(fn);
      return 0;
    }) as typeof setTimeout);
    const fetched = vi.spyOn(window, 'fetch').mockImplementation(
      (_url, init) =>
        new Promise((_done, fail) => {
          init?.signal?.addEventListener('abort', () => fail(init.signal?.reason as Error));
        }),
    );
    // Everything but the network is the test's own.
    const { transport } = new App({ name: world.name })['p'];
    const app = world.tab({ transport });
    await app.start();
    await until(() => fetched.mock.calls.length === 1);
    expect(ends).toHaveLength(1);
    expect(app.phase).toBe('booting');
    ends[0]?.();
    await until(() => app.phase === 'signed_out');
    expect(app).toMatchObject({ reason: 'offline', last: { status: 'offline' } });
  });
});
