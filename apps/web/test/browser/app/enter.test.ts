import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/lib/app/app.svelte';
import { webLock } from '../../../src/lib/app/lock';
import { leftovers } from '../../../src/lib/app/wipe';
import { DexieStore } from '../../../src/lib/db/store';
import { SYNC_LOCK, SyncClient } from '../../../src/lib/sync';
import { addBill, G, queued, seat, uuid } from '../../node/sync/helpers/make';
import { ANA, BRUNO } from '../../node/sync/helpers/phone';
import { until } from '../db/names';
import { asks, GUEST, joined, World, edit } from './tab';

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

describe('the way in', () => {
  /** The welcome screen of a phone that nobody is signed in on. */
  async function welcome(): Promise<App> {
    world.session = null;
    const app = await world.started();
    await world.pass(5 * SECOND);
    return app;
  }

  it('stores who is here before anybody types, and starts one round', async () => {
    const app = await welcome();
    const { length } = world.syncs;
    const seen: unknown[] = [];
    vi.spyOn(app['gaveUp'], 'drop').mockImplementationOnce(async () => {
      seen.push(app.phase, app.asking, (await app.store.meta()).identity);
      await expect(app.create(addBill(1))).rejects.toThrow('not_ready');
    });
    const answer = await app.enter(asks(world, ANA), [uuid('op', 9)]);
    expect(answer).toMatchObject({ ok: true });
    expect(seen).toEqual(['signed_out', true, ANA]);
    expect(app).toMatchObject({ phase: 'ready', reason: null, identity: ANA, asking: false });
    await app.create(addBill(1));
    await world.pass(3 * SECOND);
    expect(world.syncs.length).toBeGreaterThan(length);
    expect(world.sent).toEqual([uuid('op', 1)]);
  });

  describe('with changes that the person gives up for it', () => {
    /** A person with three changes that were not sent. */
    async function typed(): Promise<App> {
      const app = await world.started();
      await world.pass(5 * SECOND);
      await world.network(false);
      for (const n of [1, 2, 3]) await app.create(addBill(n));
      world.isOnline = true;
      return app;
    }
    const given = [uuid('op', 1), uuid('op', 2)];

    it('deletes them before anything is sent, and never calls them unsent', async () => {
      const app = await typed();
      await app.enter(asks(world, ANA), given);
      expect(await app.store.outbox()).toHaveLength(1);
      await world.pass(5 * SECOND);
      expect(world.sent).toEqual([uuid('op', 3)]);
      expect(app).toMatchObject({ undropped: 0, discarded: 0 });
      expect(await leftovers(world.name)).toEqual([`database:${world.name}`]);
    });

    it('keeps them when it was refused', async () => {
      const app = await typed();
      await app.enter(() => Promise.resolve({ ok: false, code: 'wrong_code' }), given);
      expect(app.undropped).toBe(0);
      await world.pass(35 * SECOND);
      expect(world.sent).toEqual([1, 2, 3].map((n) => uuid('op', n)));
    });

    it.each([false, true])(
      'sends nothing until they are deleted, and says so (no room to remember it: %s)',
      async (isFull) => {
        let app = await typed();
        world.isOnline = false;
        const other = isFull ? null : await world.started();
        world.isOnline = true;
        let isAway = true;
        const real = DexieStore.prototype.commit;
        vi.spyOn(DexieStore.prototype, 'commit').mockImplementation(function (this: DexieStore, c) {
          if (isAway && c.outboxDel?.includes(uuid('op', 1)) === true)
            return Promise.reject(new Error('no'));
          return real.call(this, c);
        });
        if (isFull)
          vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('full', 'QuotaExceededError');
          });
        expect(await app.enter(asks(world, ANA), given)).toMatchObject({ ok: true });
        expect(app).toMatchObject({ phase: 'ready', undropped: 2 });
        const { length } = world.syncs;
        await world.network(true);
        await world.pass(65 * SECOND);
        expect(world.syncs).toHaveLength(length);
        if (other !== null) {
          // Nor in another tab, nor after a restart.
          expect(other.undropped).toBe(2);
          await world.stop(app);
          app = await world.started();
          await world.pass(5 * SECOND);
          expect(app).toMatchObject({ phase: 'ready', undropped: 2 });
        }
        expect(world.sent).toEqual([]);
        isAway = false;
        await world.pass(35 * SECOND);
        expect(world.sent).toEqual([uuid('op', 3)]);
        expect(app).toMatchObject({ undropped: 0, discarded: 0 });
        expect(await leftovers(world.name)).toEqual([`database:${world.name}`]);
      },
    );
  });

  it('counts the sign-in before the client goes on, so that late answers are void', async () => {
    const app = await welcome();
    const changeWho = vi.spyOn(SyncClient.prototype, 'changeWho');
    let count = 0;
    changeWho.mockImplementation(async (ask) => {
      const answer = await ask();
      count = app['signIns'];
      return answer;
    });
    await app.enter(asks(world, ANA));
    expect(count).toBe(1);
  });

  it('holds the lock of the sync while it asks', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    expect(world.timers.count).toBe(1);
    let outcome: unknown;
    await app.enter(async () => {
      outcome = await webLock.run(SYNC_LOCK, () => Promise.resolve('free'), { ifFree: true });
      // Nor does the clock ask for a round until it is known who is here.
      expect(world.timers.count).toBe(0);
      return asks(world, ANA)();
    });
    expect(outcome).toBe('taken');
  });

  it('gives a guest a place in the group that was joined', async () => {
    const app = await welcome();
    world.server.addName(G, seat(3), 'Mom');
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    await app.enter(asks(world, GUEST, joined(GUEST)));
    await app.create(addBill(1, [seat(3), seat(1)]));
    await world.pass(5 * SECOND);
    expect(world.server.landed.get(uuid('op', 1))).toEqual({ ...GUEST, seat: seat(3) });
  });

  it('says what was refused, and everything is as before', async () => {
    const app = await world.started();
    const answer = await app.enter(() => Promise.resolve({ ok: false, code: 'wrong_code' }));
    expect(answer).toEqual({ ok: false, code: 'wrong_code' });
    expect(app).toMatchObject({ phase: 'ready', asking: false });
    expect((await app.store.meta()).asked).toBe(false);
    await app.create(addBill(1));
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([uuid('op', 1)]);
  });

  it.each(['offline', 'blocked', 'internal', 'unknown', 'quota_exhausted'])(
    'asks nothing and takes nothing after an answer that was lost (%s), until the person leaves',
    async (code) => {
      const app = await world.started();
      await world.pass(5 * SECOND);
      const { length } = world.requests;
      await app.enter(() => {
        // It worked, so the old session is over.
        world.session = BRUNO;
        return Promise.resolve({ ok: false, code });
      });
      expect(app.asking).toBe(true);
      await expect(app.create(addBill(1))).rejects.toThrow('not_ready');
      expect(await app.change(edit(1, 20))).toEqual({ ok: false, why: 'later' });
      // Nor in another tab, whose round would find the session over.
      const other = await world.started();
      await world.network(true);
      await world.pass(110 * SECOND);
      expect(world.requests).toHaveLength(length);
      expect(await app.store.groups()).toHaveLength(1);
      app.askWho();
      await world.pass(5 * SECOND);
      expect(world.requests.length).toBeGreaterThan(length);
      await until(() => app.identity?.tag === BRUNO.tag && other.identity?.tag === BRUNO.tag);
      expect((await app.store.meta()).asked).toBe(false);
      expect(app).toMatchObject({ phase: 'ready', asking: false });
    },
  );

  it('asks who is here at once when the person left before the answer was lost', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    const { length } = world.syncs;
    await app.enter(() => {
      app.askWho();
      return Promise.resolve({ ok: false, code: 'offline' });
    });
    expect(app.asking).toBe(false);
    await world.pass(3 * SECOND);
    expect(world.syncs.length).toBeGreaterThan(length);
    expect((await app.store.meta()).asked).toBe(false);
    await app.create(addBill(1));
  });

  it('waits ten minutes for the person at most', async () => {
    const app = await world.started();
    await app.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    const { length } = world.requests;
    await world.pass(599 * SECOND);
    expect(world.requests).toHaveLength(length);
    await world.pass(5 * SECOND);
    expect(world.requests.length).toBeGreaterThan(length);
    expect(app.asking).toBe(false);
  });

  it('of a guest in another tab ends a question too, though the client still asks', async () => {
    const one = await welcome();
    const two = await world.started();
    world.server.addName(G, seat(3), 'Mom');
    world.server.enter(G, `d:${GUEST.tag}`, seat(3));
    await one.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    // Nothing is stored that says so: no look at the store ends the question.
    const { length } = world.syncs;
    world.before = () => ({ kind: 'offline' });
    await two.enter(asks(world, GUEST, joined(GUEST)));
    await until(() => !one.asking);
    expect((await one.store.meta()).asked).toBe(true);
    world.before = () => null;
    await world.pass(31 * SECOND);
    expect(world.syncs.length).toBeGreaterThan(length);
    expect((await one.store.meta()).asked).toBe(false);
    expect([one.phase, two.phase]).toEqual(['ready', 'ready']);
  });

  it('in another tab ends a question whose answer was lost', async () => {
    const one = await welcome();
    const two = await world.started();
    await one.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    expect(one.asking).toBe(true);
    await two.enter(asks(world, ANA));
    await until(() => !one.asking);
    expect(one).toMatchObject({ phase: 'ready', identity: ANA });
    await two.create(addBill(1));
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([uuid('op', 1)]);
    expect(await one.store.groups()).toHaveLength(1);
  });

  it('is asked by another tab after two minutes, when the one that asked sleeps', async () => {
    const app = await world.started();
    const sleeper = await world.started({ after: () => () => undefined });
    await sleeper.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    const { length } = world.requests;
    await world.pass(110 * SECOND);
    await app.create(addBill(1));
    expect(await app.change(edit(1, 20))).toEqual({ ok: false, why: 'later' });
    expect(await app.history(G)).toEqual({ problem: 'busy' });
    expect(world.requests).toHaveLength(length);
    await world.pass(20 * SECOND);
    expect(world.sent).toEqual([uuid('op', 1)]);
    // Its answer says who is here, so the question is over in the tab that asked it.
    await until(() => !sleeper.asking);
    expect(sleeper).toMatchObject({ phase: 'ready', identity: ANA });
  });

  it('is no matter for another tab once it was answered, though the one that asked sleeps', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    let letGo = (): void => undefined;
    void webLock.run('pitchkin-asking', () => new Promise<void>((done) => (letGo = done)));
    await app.create(addBill(1));
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([uuid('op', 1)]);
    letGo();
  });

  it('gives each question of another tab two minutes of its own', async () => {
    await world.started();
    const sleeper = await world.started({ after: () => () => undefined });
    const ask = (): Promise<unknown> =>
      sleeper.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    await ask();
    await world.pass(100 * SECOND);
    await ask();
    sleeper.askWho();
    await world.quiet();
    expect((await sleeper.store.meta()).asked).toBe(false);
    await ask();
    const { length } = world.requests;
    await world.pass(110 * SECOND);
    expect(world.requests).toHaveLength(length);
    await world.pass(45 * SECOND);
    expect(world.requests.length).toBeGreaterThan(length);
  });

  it('can be tried again after a lost answer', async () => {
    const app = await world.started();
    await app.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    await app.enter(asks(world, ANA));
    expect(app).toMatchObject({ phase: 'ready', asking: false });
    expect((await app.store.meta()).asked).toBe(false);
  });

  it('asks who is here first when the app was stopped before an answer came', async () => {
    const app = await world.started();
    await app.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    await world.stop(app);
    const { length } = world.syncs;
    const next = await world.started();
    await world.pass(3 * SECOND);
    expect(world.syncs.length).toBeGreaterThan(length);
    expect((await next.store.meta()).asked).toBe(false);
    expect(next.phase).toBe('ready');
  });

  it('in one tab makes the other ready', async () => {
    const one = await welcome();
    const two = await world.started();
    expect(two.phase).toBe('signed_out');
    await one.enter(asks(world, ANA));
    await until(() => two.phase === 'ready');
    expect(two.identity).toEqual(ANA);
    // What the other tab asked before that is void there as well.
    await until(() => two['signIns'] === 1);
  });

  it('takes one request at a time', async () => {
    const app = await welcome();
    const ask = vi.fn(asks(world, ANA));
    const first = app.enter(ask);
    await expect(app.enter(ask)).rejects.toThrow('busy');
    await first;
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('is open again after a request that broke', async () => {
    const app = await world.started();
    await expect(app.enter(() => Promise.reject(new Error('broke')))).rejects.toThrow('broke');
    expect(app).toMatchObject({ asking: false, full: false });
    await world.pass(5 * SECOND);
    await app.create(addBill(1));
  });

  it("hides what is nobody's until the server has answered, and lets it be removed", async () => {
    // The server has answered this page before, but not the one who comes.
    const app = await world.started();
    world.session = null;
    await world.pass(31 * SECOND);
    expect(app.phase).toBe('signed_out');
    await app.store.commit({
      outboxPut: [
        queued(addBill(1), 1, { by: { tag: null, account: null, seat: null }, reason: 'identity' }),
      ],
      meta: { wiped: true },
    });
    await until(() => app.unsent.nobodys.count === 1);
    world.before = () => ({ kind: 'offline' });
    await app.enter(asks(world, ANA));
    await world.pass(3 * SECOND);
    expect(app.unsent.nobodys.count).toBe(0);
    world.before = () => null;
    await world.pass(60 * SECOND);
    expect(app.unsent).toMatchObject({ waiting: 0, kept: 0, nobodys: { count: 1 } });
    expect(await app.removeNobodys()).toBe(1);
    expect(app.unsent.nobodys).toEqual({ count: 0, oldest: null });
  });
});
