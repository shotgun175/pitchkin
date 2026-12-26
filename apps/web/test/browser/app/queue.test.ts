import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/lib/app/app.svelte';
import { webLock } from '../../../src/lib/app/lock';
import { DexieStore } from '../../../src/lib/db/store';
import { OUTBOX_LOCK } from '../../../src/lib/sync';
import {
  addBill,
  addComment,
  addSeat,
  createGroup,
  G,
  G2,
  queued,
  seat,
  uuid,
} from '../../node/sync/helpers/make';
import { addShared, ANA, BRUNO } from '../../node/sync/helpers/phone';
import { until } from '../db/names';
import { asks, GUEST, MOM, problem, World } from './tab';

const SECOND = 1_000;
const DAY = 86_400_000;

let world: World;
beforeEach(() => {
  world = new World();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  vi.restoreAllMocks();
});

describe('a new thing', () => {
  it('is kept without a network, outlasts the app, and is sent once', async () => {
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1));
    expect(app.unsent).toMatchObject({ waiting: 1, kept: 0 });
    await world.stop(app);
    world.isOnline = true;
    const next = await world.started();
    await world.pass(3 * SECOND);
    expect(world.sent).toEqual([uuid('op', 1)]);
    expect(world.server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
    await until(() => next.unsent.waiting === 0);
  });

  it('waits a minute for the network without a request, and goes at once when it is back', async () => {
    const app = await world.started();
    await world.pass(10 * SECOND);
    await world.network(false);
    const { length } = world.requests;
    await app.create(addBill(1));
    await world.pass(60 * SECOND);
    expect(world.requests).toHaveLength(length);
    await world.network(true);
    await until(() => world.sent.length === 1);
  });

  it.each([
    ['fails', problem(500, 'internal')],
    ['cannot be reached', { kind: 'offline' } as const],
  ])('goes again soon after the server %s, and not after half a minute', async (_, reply) => {
    const app = await world.started();
    await world.pass(3 * SECOND);
    world.before = () => reply;
    await app.create(addBill(1));
    await world.quiet();
    expect(world.sent).toHaveLength(1);
    world.before = () => null;
    await world.pass(8 * SECOND);
    expect(world.server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
    expect(world.sent).toHaveLength(2);
  });

  it('goes again soon when it was made without a network and the first round after that fails', async () => {
    const app = await world.started();
    await world.pass(3 * SECOND);
    await world.network(false);
    await app.create(addBill(1));
    // The browser says that there is a network before anything comes through.
    world.before = () => ({ kind: 'offline' });
    await world.network(true);
    expect(world.sent).toHaveLength(1);
    world.before = () => null;
    await world.pass(8 * SECOND);
    expect(world.server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
  });

  it('goes again soon when the first round after a start fails', async () => {
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1));
    await world.stop(app);
    await world.network(true);
    world.before = () => ({ kind: 'offline' });
    await world.started();
    await world.pass(3 * SECOND);
    expect(world.sent.length).toBeGreaterThan(0);
    world.before = () => null;
    await world.pass(15 * SECOND);
    expect(world.server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
  });

  it('is tried less and less often while the server cannot be reached', async () => {
    // Without chance each wait is the shortest of its kind.
    const app = await world.started({ rng: { fill: (bytes) => bytes.fill(0) } });
    await world.pass(3 * SECOND);
    const tries: number[] = [];
    world.before = () => {
      if (world.sent.length > tries.length) tries.push(world.timers.clock.now());
      return { kind: 'offline' };
    };
    await app.create(addBill(1));
    await world.pass(130 * SECOND);
    // The client itself would let the next one go after two seconds.
    const waits = tries.slice(1).map((at, n) => at - (tries[n] ?? 0));
    // Nothing says that the server wants to be left alone, and what others changed waits as well.
    const calm = [30_000, 30_000, 30_000];
    expect(waits).toEqual([2_500, 5_000, 10_000, 20_000, ...calm]);
  });

  it('goes again only with the clock when the server has answered that it waits', async () => {
    const app = await world.started();
    await world.pass(3 * SECOND);
    world.server.odd.capFrom = () => 0;
    await app.create(addBill(1));
    await world.quiet();
    expect(app.last?.status).toBe('waiting');
    const { length } = world.syncs;
    await world.pass(25 * SECOND);
    expect(world.syncs).toHaveLength(length);
  });

  it('is no reason to stop looking who is here once the server says that nobody is', async () => {
    const app = await world.started();
    await world.pass(3 * SECOND);
    world.session = null;
    await app.create(addBill(1));
    await world.quiet();
    expect(app.phase).toBe('signed_out');
    await world.show(false);
    await world.pass(61 * SECOND);
    const { length } = world.syncs;
    await world.show(true);
    expect(world.syncs).toHaveLength(length + 1);
  });

  it('is typed in one round after another, and none is forgotten', async () => {
    const app = await world.started();
    let answer = (): void => undefined;
    world.before = () => new Promise((done) => (answer = () => done(null)));
    await app.create(addBill(1));
    void world.pass(3 * SECOND);
    await until(() => world.sent.length === 1);
    await app.create(addBill(2));
    world.before = () => null;
    answer();
    await world.quiet();
    await world.pass(3 * SECOND);
    expect(world.sent).toEqual([uuid('op', 1), uuid('op', 2)]);
  });

  it('gets a number of its own in each of two tabs', async () => {
    const [one, two] = [await world.started(), await world.started()];
    await world.network(false);
    await Promise.all([
      ...[1, 2, 3].map((n) => one.create(addBill(n))),
      ...[4, 5, 6].map((n) => two.create(addBill(n))),
    ]);
    const ns = (await one.store.outbox()).map(({ n }) => n);
    expect(ns.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('is not taken for the one who came in another tab since the form was opened', async () => {
    const app = await world.started();
    // What the other tab stored has not been shown here yet.
    const other = new DexieStore((await world.started()).store['db']);
    let isTaken: unknown;
    await webLock.run(OUTBOX_LOCK, async () => {
      isTaken = app.create(addBill(1)).catch((error: unknown) => error);
      await other.commit({ meta: { identity: { tag: MOM.tag, account: MOM.account } } });
    });
    expect(await isTaken).toMatchObject({ message: 'identity' });
    expect(await app.store.outbox()).toEqual([]);
  });

  it('is refused where a guest would start a group', async () => {
    world.session = GUEST;
    world.server.enter(G, `d:${GUEST.tag}`, seat(1));
    const app = await world.started();
    await expect(app.create(createGroup(1, G2))).rejects.toThrow('guest');
    await app.create(addBill(2));
    expect(await app.store.outbox()).toHaveLength(1);
  });

  it('is said not to be kept when the disk takes no more', async () => {
    const app = await world.started();
    const commit = vi
      .spyOn(DexieStore.prototype, 'commit')
      .mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
    await expect(app.create(addBill(1))).rejects.toThrow('full');
    expect(app.full).toBe(true);
    commit.mockRestore();
    await app.create(addBill(1));
    expect(app.full).toBe(false);
  });

  it.each([
    ['a connection that was dropped', new DOMException('Connection lost', 'UnknownError'), false],
    [
      'an error of the database around the one that says it',
      Object.assign(new Error('x'), {
        name: 'AbortError',
        inner: new DOMException('full', 'QuotaExceededError'),
      }),
      true,
    ],
  ])('is not kept after %s, and only a full phone is said to be full', async (_, error, isFull) => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    const commit = vi.spyOn(DexieStore.prototype, 'commit').mockRejectedValue(error);
    await expect(app.create(addBill(1))).rejects.toThrow();
    expect(app.full).toBe(isFull);
    await world.pass(60 * SECOND);
    expect(app.full).toBe(isFull);
    await expect(app.enter(asks(world, ANA))).rejects.toThrow();
    expect(app.full).toBe(isFull);
    commit.mockRestore();
    await app.create(addBill(1));
    expect(app.full).toBe(false);
  });
});

describe('changes made under another name', () => {
  /** Leaves two bills of Ana on a phone that is Bruno's by now. */
  async function given(app: App, from: number): Promise<void> {
    await world.network(false);
    for (let n = from; n < from + 2; n += 1) await app.create(addBill(n));
  }

  it('are counted, also after a restart', async () => {
    const app = await world.started();
    await given(app, 1);
    world.session = BRUNO;
    await world.network(true);
    await world.pass(5 * SECOND);
    await until(() => app.discarded === 2);
    expect(app.identity).toEqual(BRUNO);
    await world.stop(app);
    expect((await world.started()).discarded).toBe(2);
  });

  it('add to those from before until the person says that they know', async () => {
    const app = await world.started();
    await app.store.commit({ meta: { discarded: 2 } });
    await world.network(false);
    await app.create(addBill(9));
    world.session = BRUNO;
    await world.network(true);
    await world.pass(5 * SECOND);
    await until(() => app.discarded === 3);
    await app.dismissDiscarded();
    expect(app.discarded).toBe(0);
    await world.stop(app);
    expect((await world.started()).discarded).toBe(0);
  });
});

describe('taking something back', () => {
  it('takes what needs it too, and says how much went', async () => {
    const app = await world.started();
    await world.network(false);
    await app.create(createGroup(1, G2));
    await app.create(addSeat(2, seat(5), { g: G2, name: 'Mom' }));
    await app.create(addBill(3, [seat(1), seat(5)], { g: G2 }));
    await app.create(addBill(4));
    expect(await app.remove(uuid('op', 1))).toEqual({ dropped: 3, mayHaveLanded: [], unsure: 0 });
    expect(app.unsent.waiting).toBe(1);
  });

  it('says that one may have been sent, and not of one that was refused', async () => {
    const app = await world.started();
    await world.network(false);
    await app.store.commit({
      outboxPut: [
        queued(addBill(1), 1, { tries: 1 }),
        queued(addComment(2, uuid('thing', 9)), 2, { tries: 1, reason: 'seat_cap' }),
      ],
    });
    expect(await app.remove(uuid('op', 1))).toMatchObject({ dropped: 1, unsure: 1 });
    expect(await app.remove(uuid('op', 2))).toMatchObject({ dropped: 1, unsure: 0 });
  });

  it('asks the server first when it may have the change', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    await app.store.commit({ outboxPut: [queued(addBill(1), 1, { tries: 1 })] });
    expect(await app.remove(uuid('op', 1))).toMatchObject({ dropped: 0, unsure: 0 });
    expect(world.server.head(G, uuid('thing', 1))).toBeDefined();
  });

  it('waits for a request that has it, and then finds that it landed', async () => {
    const app = await world.started();
    let answer = (): void => undefined;
    world.before = () => new Promise((done) => (answer = () => done(null)));
    await app.create(addBill(1));
    void world.pass(3 * SECOND);
    await until(() => world.sent.length === 1);
    const removed = app.remove(uuid('op', 1));
    await new Promise((done) => setTimeout(done, 100));
    expect(await app.store.outbox()).toHaveLength(1);
    world.before = () => null;
    answer();
    expect(await removed).toMatchObject({ dropped: 0, unsure: 0 });
  });

  it('waits for a request of another tab that has it', async () => {
    const [one, two] = [await world.started(), await world.started()];
    await world.pass(5 * SECOND);
    let answer = (): void => undefined;
    world.before = () => new Promise((done) => (answer = () => done(null)));
    await one.create(addBill(1));
    await until(() => world.sent.length === 1);
    const removed = two.remove(uuid('op', 1));
    await new Promise((done) => setTimeout(done, 100));
    expect(await two.store.outbox()).toHaveLength(1);
    world.before = () => null;
    answer();
    expect(await removed).toMatchObject({ dropped: 0, unsure: 0 });
  });

  it('lets a refused one wait again', async () => {
    const app = await world.started();
    await world.network(false);
    await app.store.commit({
      outboxPut: [
        queued(addBill(1), 1, { tries: 1, reason: 'seat_cap' }),
        queued(addBill(2), 2, { tries: 1, reason: 'invalid' }),
      ],
    });
    expect(await app.sendAgain(uuid('op', 1))).toBe(true);
    expect(await app.sendAgain(uuid('op', 2))).toBe(false);
    expect(app.unsent).toMatchObject({ waiting: 1, blocked: 1 });
  });
});

describe('what a guest left', () => {
  it('is kept while the phone is in another group, for as long as it takes', async () => {
    world.session = GUEST;
    world.server.enter(G, `d:${GUEST.tag}`, seat(1));
    world.server.enter(G, `d:${MOM.tag}`, seat(1));
    addShared(world.server, G2);
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1));
    await app.create(addBill(2));
    world.server.leave(G, `d:${GUEST.tag}`, 'link_reset');
    world.server.enter(G2, `d:${GUEST.tag}`, seat(1));
    await world.network(true);
    await world.pass(5 * SECOND);
    await until(() => app.unsent.kept === 2);
    expect(app.unsent).toMatchObject({ waiting: 0, blocked: 0, kept: 2, keptGuest: 2 });
    // Newer ones and time do not push it out.
    const many = Array.from({ length: 25 }, (_, n) => ({
      id: uuid('group', n + 50),
      name: 'Old',
      why: 'removed' as const,
      at: world.timers.clock.now() + n,
    }));
    await app.settings.update(({ goneGroups }) => ({ goneGroups: [...many, ...goneGroups] }));
    world.timers.clock.advance(31 * DAY);
    await app.syncNow('change');
    const { goneGroups } = await app.settings.all();
    expect(goneGroups).toMatchObject([{ id: G, name: 'Book club', why: 'link_reset' }]);
  });
});

describe('a group that left', () => {
  it('is remembered with its name, and forgotten when it is back', async () => {
    const app = await world.started();
    world.server.leave(G, `a:${ANA.account}`, 'removed');
    await world.pass(31 * SECOND);
    expect((await app.settings.all()).goneGroups).toMatchObject([
      { id: G, name: 'Book club', why: 'removed' },
    ]);
    world.server.enter(G, `a:${ANA.account}`, seat(1));
    await world.pass(31 * SECOND);
    expect((await app.settings.all()).goneGroups).toEqual([]);
  });

  it('is not named to the next person, but for its changes', async () => {
    addShared(world.server, G2);
    const app = await world.started();
    await world.network(false);
    await app.create(addBill(1, undefined, { g: G2 }));
    world.server.leave(G, `a:${ANA.account}`, 'removed');
    world.server.leave(G2, `a:${ANA.account}`, 'removed');
    await world.network(true);
    await world.pass(5 * SECOND);
    expect((await app.settings.all()).goneGroups).toHaveLength(2);
    world.session = null;
    await world.pass(31 * SECOND);
    expect((await app.settings.all()).goneGroups).toMatchObject([{ id: G2, name: null }]);
    world.server.leave(G, `a:${BRUNO.account}`, 'removed');
    world.server.leave(G2, `a:${BRUNO.account}`, 'removed');
    await app.enter(asks(world, BRUNO));
    await world.quiet();
    expect(JSON.stringify(await app.settings.all())).not.toContain('Book club');
  });
});
