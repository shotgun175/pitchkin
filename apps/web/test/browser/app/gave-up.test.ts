import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../../src/lib/app/app.svelte';
import { GaveUp } from '../../../src/lib/app/gave-up';
import { leftovers } from '../../../src/lib/app/wipe';
import { DexieStore } from '../../../src/lib/db/store';
import { addBill, addComment, addSeat, bill, G, seat, uuid } from '../../node/sync/helpers/make';
import { ANA } from '../../node/sync/helpers/phone';
import type { Session } from '../../node/sync/helpers/server';
import { until } from '../db/names';
import { asks, GUEST, joined, MOM, World, type Past } from './tab';

const SECOND = 1_000;
/** The person said that these two may go, and nothing of a third one. */
const GIVEN = [uuid('op', 1), uuid('op', 2)];
const KEPT = uuid('op', 3);

let world: World;
/** A phone of each that has three changes, which were typed without a network. */
const pasts = new Map<Session, Past>();

/** Lets a guest into the group that Ana and Bruno share. */
const letIn = (as = seat(3)): void => world.server.enter(G, `d:${GUEST.tag}`, as);
/** Who had the phone at first, and Mom's name in the group. */
function had(who: Session): void {
  world.server.addName(G, seat(3), 'Mom');
  if (who.account === null) letIn();
  world.session = who;
}

// It takes WebKit seconds, and each test goes on from a copy.
beforeAll(async () => {
  for (const who of [ANA, GUEST]) {
    world = new World();
    had(who);
    const app = await world.started();
    await world.pass(5 * SECOND);
    await world.network(false);
    for (const n of [1, 2, 3]) await app.create(addBill(n));
    await world.stop(app);
    pasts.set(who, await world.past());
    await world.end();
  }
}, 30_000);
beforeEach(() => {
  world = new World();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  localStorage.clear();
  vi.restoreAllMocks();
});

// Each of these is a phone with a past, and WebKit writes slowly.
describe('what was given up for a sign-in whose answer was lost', { timeout: 30_000 }, () => {
  /** A phone with three changes that were not sent, and with a session that goes on or is over. */
  async function typed(who: Session, isOver: boolean): Promise<App> {
    had(who);
    await world.begin(pasts.get(who) as Past);
    if (isOver) world.session = null;
    world.before = ({ path }) => (path === '/api/sync' && !isOver ? { kind: 'offline' } : null);
    const app = await world.started();
    await world.pass(5 * SECOND);
    expect(app.phase).toBe(isOver ? 'signed_out' : 'ready');
    expect(await queue(app)).toHaveLength(3);
    world.before = () => null;
    world.requests.length = 0;
    return app;
  }

  /** Asks to come in and loses the answer; `now` is whose cookie the phone has after it. */
  const loses = (app: App, now: Session | null, given = GIVEN): Promise<unknown> =>
    app.enter(() => {
      world.session = now;
      return Promise.resolve({ ok: false, code: 'offline' });
    }, given);

  const queue = async (app: App): Promise<string[]> =>
    (await app.store.outbox()).map(({ id }) => id);
  const isClean = async (): Promise<void> =>
    expect(await leftovers(world.name)).toEqual([`database:${world.name}`]);

  /** Leaves the screen, so that rounds start again. */
  async function leaves(app: App, ms = 5 * SECOND): Promise<void> {
    app.askWho();
    await world.pass(ms);
  }

  it('is never sent when the server had signed her in', async () => {
    const app = await typed(ANA, true);
    await loses(app, ANA);
    await leaves(app, 35 * SECOND);
    expect(world.sent).toEqual([KEPT]);
    expect(await queue(app)).toEqual([]);
    expect(app).toMatchObject({ phase: 'ready', identity: ANA, discarded: 0, undropped: 0 });
    await isClean();
  });

  it('is not lost when the sign-in had failed', async () => {
    const app = await typed(ANA, true);
    await loses(app, null);
    await leaves(app);
    expect(app.phase).toBe('signed_out');
    expect(await queue(app)).toEqual([...GIVEN, KEPT]);
    await isClean();
    // Whoever signs in now without giving anything up keeps it all.
    await app.enter(asks(world, ANA));
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([...GIVEN, KEPT]);
    expect(app.discarded).toBe(0);
  });

  it('is known after a restart', async () => {
    const app = await typed(ANA, true);
    await loses(app, ANA);
    await world.stop(app);
    const next = await world.started();
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([KEPT]);
    expect(next).toMatchObject({ phase: 'ready', discarded: 0, undropped: 0 });
    await isClean();
  });

  it.each<[string, Session | null, string[], string[]]>([
    ['and lets the rest go', ANA, [KEPT], []],
    ['and keeps it when nobody is signed in', null, [], [...GIVEN, KEPT]],
  ])('is known to another tab that makes the round, %s', async (_what, now, sent, left) => {
    const first = await typed(ANA, true);
    await loses(first, now);
    const other = await world.started();
    world.requests.length = 0;
    // Another tab waits two minutes for the one that asked.
    world.timers.clock.advance(121 * SECOND);
    await world.pass(5 * SECOND);
    expect(world.syncs.length).toBeGreaterThan(0);
    expect(world.sent).toEqual(sent);
    expect(await queue(other)).toEqual(left);
    expect(other).toMatchObject({ discarded: 0, undropped: 0 });
    await isClean();
    // The tab that asked goes by the same note, and not by one of its own.
    await first.enter(asks(world, ANA));
    await other.create(addBill(4));
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([...sent, ...left, uuid('op', 4)]);
  });

  it('of somebody else is not counted as not sent, and what nobody gave up is', async () => {
    const app = await typed(ANA, true);
    await loses(app, MOM);
    await leaves(app);
    expect(world.sent).toEqual([]);
    expect(await queue(app)).toEqual([]);
    expect(app).toMatchObject({ phase: 'ready', identity: MOM, discarded: 1, undropped: 0 });
    await isClean();
  });

  describe('of a guest who is still in the group', () => {
    it('goes when the sign-in had worked, and is not counted', async () => {
      const app = await typed(GUEST, false);
      await loses(app, ANA);
      await leaves(app);
      expect(world.sent).toEqual([]);
      expect(await queue(app)).toEqual([]);
      // Ana has a name of her own there, so the third one cannot be hers.
      expect(app).toMatchObject({ identity: ANA, discarded: 1, undropped: 0 });
      await isClean();
    });

    it('goes also where the account keeps their place, so that they could be sent', async () => {
      const app = await typed(GUEST, false);
      const now: Session = { tag: GUEST.tag, account: uuid('account', 7) };
      world.server.enter(G, `a:${now.account}`, seat(3));
      await loses(app, now);
      await leaves(app);
      expect(world.sent).toEqual([KEPT]);
      expect(await queue(app)).toEqual([]);
      expect(app).toMatchObject({ identity: now, discarded: 0, undropped: 0 });
      await isClean();
    });

    it('is sent as before when it had failed: a guest who stays one did not sign in', async () => {
      const app = await typed(GUEST, false);
      await loses(app, GUEST);
      await leaves(app);
      expect(world.sent).toEqual([...GIVEN, KEPT]);
      expect(app).toMatchObject({ identity: GUEST, discarded: 0, undropped: 0 });
      await isClean();
    });

    it('goes when they joined under another name, and is not counted', async () => {
      const app = await typed(GUEST, false);
      world.server.addName(G, seat(4), 'Dad');
      letIn(seat(4));
      await loses(app, GUEST);
      await leaves(app);
      expect(world.sent).toEqual([]);
      // The client takes the old name off the third one, and nobody can send it any more.
      expect(await queue(app)).toEqual([KEPT]);
      expect(app).toMatchObject({ identity: GUEST, discarded: 0, undropped: 0 });
      expect(app.unsent.nobodys.count).toBe(1);
      await isClean();
    });

    it('goes when their session was over and they joined as another device', async () => {
      const app = await typed(GUEST, true);
      const next: Session = { tag: MOM.tag, account: null };
      world.server.enter(G, `d:${next.tag}`, seat(3));
      await loses(app, next);
      await leaves(app);
      expect(world.sent).toEqual([KEPT]);
      expect(app).toMatchObject({ identity: next, discarded: 0, undropped: 0 });
      await isClean();
    });
  });

  it('waits, and says so, when the same account was here all the time, which proves nothing', async () => {
    let app = await typed(ANA, false);
    await loses(app, ANA);
    await leaves(app);
    expect(world.sent).toEqual([KEPT]);
    expect(await queue(app)).toEqual(GIVEN);
    expect(app).toMatchObject({ phase: 'ready', undropped: 2, discarded: 0 });
    await world.stop(app);
    app = await world.started();
    await world.pass(35 * SECOND);
    expect(app.undropped).toBe(2);
    expect(world.sent).toEqual([KEPT]);
    // Whoever comes in with the same choice settles it.
    await app.enter(asks(world, ANA), GIVEN);
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([KEPT]);
    expect(await queue(app)).toEqual([]);
    expect(app.undropped).toBe(0);
    await isClean();
  });

  it('goes when the same account is here as another device, which only a sign-in makes', async () => {
    const app = await typed(ANA, false);
    await loses(app, { ...ANA, tag: MOM.tag });
    await leaves(app);
    // Once under the name of the old device, which the server leaves alone, and once under the new one.
    expect(world.sent).toEqual([KEPT, KEPT]);
    expect(await queue(app)).toEqual([]);
    expect(app.undropped).toBe(0);
  });

  it('is judged by who was here before the first request without an answer', async () => {
    const { store } = await typed(ANA, false);
    const [first, second] = GIVEN as [string, string];
    const gaveUp = new GaveUp();
    gaveUp.ask([first], null);
    // The app was stopped between the good answer to a sync and what it says of this.
    gaveUp.ask([second], ANA);
    await gaveUp.hear(store, ANA);
    expect(gaveUp).toMatchObject({ ids: [second], held: [] });
  });

  it('is not forgotten when what was given up before it is deleted', async () => {
    const { store } = await typed(ANA, true);
    const [first, second] = GIVEN as [string, string];
    const gaveUp = new GaveUp();
    gaveUp.ask([first], null);
    gaveUp.settle();
    gaveUp.ask([second], null);
    await gaveUp.drop(store);
    expect(gaveUp).toMatchObject({ ids: [], all: [second] });
    expect((await store.outbox()).map(({ id }) => id)).toEqual([second, KEPT]);
  });

  it('that is certain by now stays so when the next request works too', () => {
    const [first, second] = GIVEN as [string, string];
    const gaveUp = new GaveUp();
    gaveUp.ask([first], null);
    gaveUp.settle();
    // The store has not deleted the first one yet.
    gaveUp.ask([second], null);
    gaveUp.settle();
    expect(gaveUp.ids).toEqual([first, second]);
  });

  it('that is certain by now stays so when somebody comes in elsewhere, also without room', () => {
    const [first, second] = GIVEN as [string, string];
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const gaveUp = new GaveUp();
    gaveUp.ask([first], null);
    gaveUp.settle();
    gaveUp.ask([second], null);
    expect(gaveUp.all).toEqual([first, second]);
    gaveUp.yield();
    expect(gaveUp.all).toEqual([first]);
  });

  it('is still given up when she tries again and is refused', async () => {
    const app = await typed(ANA, true);
    await loses(app, ANA);
    // It says nothing of the first request.
    await app.enter(() => Promise.resolve({ ok: false, code: 'wrong_code' }), [...GIVEN, KEPT]);
    await leaves(app);
    expect(world.sent).toEqual([KEPT]);
    expect(await queue(app)).toEqual([]);
    await isClean();
  });

  it('is given up for good when she tries again and comes in', async () => {
    const app = await typed(ANA, true);
    await loses(app, null);
    await app.enter(asks(world, ANA), GIVEN);
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([KEPT]);
    expect(await queue(app)).toEqual([]);
    await isClean();
  });

  it('counts as such also when the request broke', async () => {
    const app = await typed(ANA, true);
    const broken = app.enter(() => {
      world.session = ANA;
      return Promise.reject(new Error('broke'));
    }, GIVEN);
    await expect(broken).rejects.toThrow('broke');
    // Whether it had left nobody knows, so a round asks at once.
    await world.pass(5 * SECOND);
    expect(world.sent).toEqual([KEPT]);
    expect(app).toMatchObject({ phase: 'ready', identity: ANA });
    await isClean();
  });

  it('lets nothing be sent until the store has deleted it, and says so', async () => {
    const app = await typed(ANA, true);
    let isAway = true;
    const real = DexieStore.prototype.commit;
    vi.spyOn(DexieStore.prototype, 'commit').mockImplementation(function (this: DexieStore, c) {
      if (isAway && c.outboxDel?.includes(uuid('op', 1)) === true)
        return Promise.reject(new Error('no'));
      return real.call(this, c);
    });
    await loses(app, ANA);
    await leaves(app);
    expect(world.sent).toEqual([]);
    expect(app).toMatchObject({ phase: 'ready', undropped: 2 });
    isAway = false;
    await world.pass(35 * SECOND);
    expect(world.sent).toEqual([KEPT]);
    expect(app).toMatchObject({ undropped: 0, discarded: 0 });
    await isClean();
  });

  describe('counts by the last choice', () => {
    const [first, second] = GIVEN as [string, string];
    /** What landed on the server, in the end. */
    const landed = (): string[] => [...world.server.landed.keys()].sort();

    it.each<[string, string[], string[]]>([
      ['keeps it all', [], [first, second, KEPT]],
      ['gives up another one', [KEPT], [first, second]],
    ])('when she %s and comes in', async (_what, given, sent) => {
      const app = await typed(ANA, true);
      await loses(app, null);
      await app.enter(asks(world, ANA), given);
      await world.pass(5 * SECOND);
      expect(landed()).toEqual(sent);
      expect(app).toMatchObject({ discarded: 0, undropped: 0 });
      expect(await queue(app)).toEqual([]);
      await isClean();
    });

    it.each<[string, string[], string[]]>([
      ['keeps it all', [], [first, second, KEPT]],
      ['gives up another one', [KEPT], [first, second]],
    ])('when she %s and that answer is lost too', async (_what, given, sent) => {
      const app = await typed(ANA, true);
      await loses(app, null);
      await loses(app, ANA, given);
      await leaves(app);
      expect(landed()).toEqual(sent);
      expect(app).toMatchObject({ discarded: 0, undropped: 0 });
      await isClean();
    });

    it('but not by one that was refused', async () => {
      const app = await typed(ANA, true);
      await loses(app, ANA);
      await app.enter(() => Promise.resolve({ ok: false, code: 'wrong_code' }));
      await leaves(app);
      expect(landed()).toEqual([KEPT]);
      await isClean();
    });

    it.each([false, true])('when she makes it in another tab (no room: %s)', async (isFull) => {
      const app = await typed(ANA, true);
      const other = await world.started();
      if (isFull)
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('full', 'QuotaExceededError');
        });
      await loses(app, null);
      await other.enter(asks(world, ANA));
      // The first tab may make the next round.
      await until(() => app.phase === 'ready');
      await world.stop(other);
      await world.pass(35 * SECOND);
      expect(landed()).toEqual([first, second, KEPT]);
      expect(app).toMatchObject({ discarded: 0, undropped: 0 });
      await isClean();
    });

    describe('and the word that somebody came in another tab', () => {
      let word: BroadcastChannel;
      beforeEach(() => (word = new BroadcastChannel('pitchkin')));
      afterEach(() => word.close());
      const isFull = (): void => {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('full', 'QuotaExceededError');
        });
      };

      it.each([false, true])('takes a newer one back no more (no room: %s)', async (hasNoRoom) => {
        const app = await typed(ANA, true);
        if (hasNoRoom) isFull();
        const looks = vi.spyOn(app.store, 'read');
        await app.enter(async () => {
          const { length } = looks.mock.calls;
          word.postMessage({ t: 'who' });
          await until(() => looks.mock.calls.length > length);
          return asks(world, ANA)();
        }, GIVEN);
        await world.pass(35 * SECOND);
        expect(landed()).toEqual([KEPT]);
        expect(app).toMatchObject({ discarded: 0, undropped: 0 });
        await isClean();
      });

      it('takes an older one back while the newer request waits its turn', async () => {
        const app = await typed(ANA, true);
        isFull();
        await loses(app, null);
        let letGo = (): void => undefined;
        await new Promise<void>((held) => {
          void navigator.locks.request('pitchkin-sync', async () => {
            held();
            await new Promise<void>((done) => (letGo = done));
          });
        });
        const ask = vi.fn(() => Promise.resolve({ ok: false as const, code: 'wrong_code' }));
        const refused = app.enter(ask);
        await until(async () => ((await navigator.locks.query()).pending ?? []).length > 0);
        // Ana came in there and gave nothing up.
        world.session = ANA;
        await app.store.commit({ meta: { identity: ANA, asked: false } });
        word.postMessage({ t: 'who' });
        await until(() => app.identity?.account === ANA.account);
        expect(ask).not.toHaveBeenCalled();
        letGo();
        await refused;
        await world.pass(35 * SECOND);
        expect(landed()).toEqual([first, second, KEPT]);
        expect(app).toMatchObject({ discarded: 0, undropped: 0 });
        await isClean();
      });
    });

    it('when a guest whose sign-in failed joins instead, on the same screen', async () => {
      const app = await typed(GUEST, false);
      await loses(app, GUEST);
      await app.enter(asks(world, GUEST, joined(GUEST)));
      await world.pass(5 * SECOND);
      expect(landed()).toEqual([first, second, KEPT]);
      expect(app).toMatchObject({ discarded: 0, undropped: 0 });
      await isClean();
    });

    it('when a guest whose session is over opens the link again and picks the same name', async () => {
      const app = await typed(GUEST, true);
      // The server is in trouble, and so it cannot say who is here either.
      world.before = ({ path }) => (path === '/api/sync' ? { kind: 'offline' } : null);
      await app.enter(() => Promise.resolve({ ok: false, code: 'internal' }), GIVEN);
      await leaves(app, 35 * SECOND);
      world.before = () => null;
      const next: Session = { tag: MOM.tag, account: null };
      world.server.enter(G, `d:${next.tag}`, seat(3));
      await app.enter(asks(world, next, joined(next)));
      await world.pass(5 * SECOND);
      expect(landed()).toEqual([first, second, KEPT]);
      expect(app).toMatchObject({ discarded: 0, undropped: 0 });
      await isClean();
    });
  });

  it('takes what needs it along, and what was typed since is told as not sent', async () => {
    const app = await typed(ANA, true);
    world.session = ANA;
    await app.enter(asks(world, ANA));
    await world.pass(5 * SECOND);
    expect(await queue(app)).toEqual([]);
    await world.network(false);
    await app.create(addSeat(5, seat(8), { name: 'Zoe' }));
    await loses(app, { ...ANA, tag: MOM.tag }, [uuid('op', 5)]);
    app.askWho();
    const made = addBill(6);
    await app.create({ ...made, s: bill(uuid('thing', 6), [seat(1), seat(8)]) } as typeof made);
    await app.create(addComment(7, uuid('thing', 6)));
    await app.create(addBill(8));
    expect(await queue(app)).toHaveLength(4);
    world.requests.length = 0;
    await world.network(true);
    await world.pass(5 * SECOND);
    expect(await queue(app)).toEqual([]);
    // The name goes, the bill needs it, and the comment needs the bill.
    expect(world.server.landed.has(uuid('op', 8))).toBe(true);
    for (const n of [5, 6, 7]) expect(world.sent).not.toContain(uuid('op', n));
    expect(app).toMatchObject({ discarded: 2, undropped: 0 });
    // It is stored together with the deletion, and told once.
    await app.dismissDiscarded();
    await world.pass(35 * SECOND);
    expect(app.discarded).toBe(0);
    await isClean();
  });

  it('is held back by the page itself on a phone that has no room to remember it', async () => {
    const app = await typed(ANA, true);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await loses(app, ANA);
    expect(localStorage).toHaveLength(0);
    await leaves(app);
    expect(world.sent).toEqual([KEPT]);
    expect(await queue(app)).toEqual([]);
  });
});
