import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/lib/app/app.svelte';
import { webLock } from '../../../src/lib/app/lock';
import { leftovers } from '../../../src/lib/app/wipe';
import { PitchkinDb } from '../../../src/lib/db/schema';
import { DexieStore } from '../../../src/lib/db/store';
import { OUTBOX_LOCK, SYNC_LOCK, SyncClient, type Reply } from '../../../src/lib/sync';
import {
  addBill,
  addComment,
  addSeat,
  bill,
  createGroup,
  G,
  G2,
  queued,
  seat,
  uuid,
} from '../../node/sync/helpers/make';
import { addShared, ANA, BRUNO } from '../../node/sync/helpers/phone';
import { until } from '../db/names';
import { asks, GUEST, joined, MOM, problem, World } from './tab';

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

/** A change to a bill, made on its first state. */
const edit = (n: number, op: number, b = 1, d = 'Dinner'): ReturnType<typeof addBill> => {
  const e = uuid('thing', n);
  const made = addBill(op);
  return { ...made, e, b, ep: 1, s: bill(e, [seat(1), seat(2)], 1_000, d) } as typeof made;
};
/** Answers a sync in place of the server. */
const syncsGet =
  (reply: Reply) =>
  ({ path }: { path: string }): Reply | null =>
    path === '/api/sync' ? reply : null;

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

  it('of an app that is too old gets the new one, once', async () => {
    const forceUpdate = vi.fn(() => Promise.resolve());
    world.server.config = { ...world.server.config, min_version: '2.0.0' };
    const app = await world.started({ forceUpdate });
    await world.pass(120 * SECOND);
    expect(app.last?.status).toBe('refresh');
    expect(forceUpdate).toHaveBeenCalledTimes(1);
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

describe('changes made under another name', () => {
  /** Leaves two bills of Ana on a phone that is Bruno's by now. */
  async function given(app: App, from: number): Promise<void> {
    await world.network(false);
    for (let n = from; n < from + 2; n += 1) await app.create(addBill(n));
  }

  it('are counted until the person says that they know, also after a restart', async () => {
    const app = await world.started();
    await given(app, 1);
    world.session = BRUNO;
    await world.network(true);
    await world.pass(5 * SECOND);
    await until(() => app.discarded === 2);
    expect(app.identity).toEqual(BRUNO);
    await world.stop(app);
    const next = await world.started();
    expect(next.discarded).toBe(2);
    await world.network(false);
    await next.create(addBill(9));
    world.session = ANA;
    await world.network(true);
    await world.pass(5 * SECOND);
    await until(() => next.discarded === 3);
    await next.dismissDiscarded();
    expect(next.discarded).toBe(0);
    await world.stop(next);
    expect((await world.started()).discarded).toBe(0);
  });
});

describe('a change that only the server can take', () => {
  /** A phone with one bill of Ana that the server has. */
  async function withBill(): Promise<App> {
    world.server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)]));
    const app = await world.started();
    await world.pass(5 * SECOND);
    return app;
  }

  it('is ok, and on the phone before it says so', async () => {
    const app = await withBill();
    expect(await app.change(edit(1, 20))).toEqual({ ok: true });
    const held = await app.store.entity(G, uuid('thing', 1));
    expect(held?.state).toMatchObject({ d: 'Dinner' });
  });

  it('is ok when its first answer was lost', async () => {
    const app = await withBill();
    const op = edit(1, 20);
    expect(await app.change(op)).toEqual({ ok: true });
    world.server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(2), seat(1)]));
    expect(await app.change(op)).toEqual({ ok: true });
  });

  it('is a conflict when somebody else was first, and the newer state is there', async () => {
    const app = await withBill();
    world.server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)], 5_000));
    expect(await app.change(edit(1, 20))).toEqual({ ok: false, why: 'conflict' });
    expect((await app.store.entity(G, uuid('thing', 1)))?.state).toMatchObject({ tot: 5_000 });
  });

  it('is a conflict with nothing since when the server went back to an earlier day', async () => {
    const app = await withBill();
    const op = edit(1, 20, 7);
    world.before = answersOp(op.id, {
      status: 409,
      code: 'conflict',
      head: world.server.head(G, uuid('thing', 1)),
      since: [],
    });
    expect(await app.change(op)).toEqual({ ok: false, why: 'conflict' });
  });

  /** Lets the server answer a sync, but for one op, whose answer is given. */
  function answersOp(id: string, answer: object): World['before'] {
    return ({ path, body }) => {
      const request = body as { ops?: { id: string }[] };
      if (path !== '/api/sync' || request.ops?.[0]?.id !== id) return null;
      const reply = world.server.handle(world.session, {
        method: 'POST',
        path,
        body: { ...request, ops: [] },
      });
      if (reply.kind !== 'ok') return reply;
      return { kind: 'ok', body: { ...(reply.body as object), results: [{ id, ...answer }] } };
    };
  }

  it.each<[string, object, object]>([
    ['too many of a day', { status: 429, code: 'daily_cap', retry_after: 9 }, { why: 'limit' }],
    ['a thing that is not there', { status: 404, code: 'not_found' }, { why: 'gone' }],
    ['a server that is too busy', { status: 409, code: 'busy' }, { why: 'later' }],
    ['nobody allowed', { status: 403, code: 'forbidden' }, { why: 'refused', reason: 'forbidden' }],
    [
      'a name that is taken',
      { status: 422, code: 'name_invalid', reason: 'invalid' },
      { why: 'refused', reason: 'name_invalid' },
    ],
    [
      'a person who has a balance',
      { status: 422, code: 'rejected', reason: 'seat_cap' },
      { why: 'refused', reason: 'seat_cap' },
    ],
  ])('says so after %s', async (_what, answer, given) => {
    const app = await withBill();
    const op = edit(1, 20);
    world.before = answersOp(op.id, answer);
    const answered = app.change(op);
    await world.pass(10 * SECOND);
    expect(await answered).toEqual({ ok: false, ...given });
  });

  it.each<[string, Reply, string]>([
    ['the network is gone', { kind: 'offline' }, 'offline'],
    ['something stands in for the server', { kind: 'blocked', status: 502 }, 'later'],
    ['the server is closed', problem(503, 'maintenance'), 'later'],
    ['the server fails', problem(500, 'internal'), 'later'],
  ])('was not made when %s', async (_what, reply, why) => {
    const app = await withBill();
    world.before = syncsGet(reply);
    expect(await app.change(edit(1, 20))).toEqual({ ok: false, why });
    expect(app.phase).toBe('ready');
    expect(app.last?.status === 'maintenance').toBe(
      why === 'later' && 'code' in reply && reply.code === 'maintenance',
    );
  });

  it('finds the session over as a round does', async () => {
    const app = await withBill();
    world.session = null;
    expect(await app.change(edit(1, 20))).toEqual({ ok: false, why: 'later' });
    expect(app).toMatchObject({ phase: 'signed_out', reason: 'expired' });
  });

  it('finds its group gone, and remembers the group', async () => {
    const app = await withBill();
    world.server.leave(G, `a:${ANA.account}`, 'removed');
    expect(await app.change(edit(1, 20))).toEqual({ ok: false, why: 'gone' });
    expect((await app.settings.all()).goneGroups).toMatchObject([{ id: G, name: 'Book club' }]);
  });

  it('asks nothing without a network', async () => {
    const app = await withBill();
    await world.network(false);
    const { length } = world.requests;
    expect(await app.change(edit(1, 20))).toEqual({ ok: false, why: 'offline' });
    expect(world.requests).toHaveLength(length);
  });

  it('of a link is ok when the link has the secret that it sent', async () => {
    const app = await withBill();
    const to = 'N'.repeat(22);
    const op = { ...addBill(20), k: 'link.set', link: { from: null, to } } as never;
    world.before = answersOp(uuid('op', 20), {
      status: 409,
      code: 'conflict',
      head: null,
      since: [],
      link: { secret: to, epoch: 2 },
    });
    expect(await app.change(op)).toEqual({ ok: true });
    world.before = answersOp(uuid('op', 20), {
      status: 409,
      code: 'conflict',
      head: null,
      since: [],
      link: { secret: 'M'.repeat(22), epoch: 2 },
    });
    expect(await app.change(op)).toEqual({ ok: false, why: 'conflict' });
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

describe('a request of the running app', () => {
  it('ends after half a minute, when a network takes it and never answers', async () => {
    const asked: number[] = [];
    const over = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      asked.push(ms);
      return over.signal;
    });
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
    expect(asked).toEqual([30_000]);
    expect(app.phase).toBe('booting');
    over.abort(new DOMException('late', 'TimeoutError'));
    await until(() => app.phase === 'signed_out');
    expect(app).toMatchObject({ reason: 'offline', last: { status: 'offline' } });
  });
});

describe('an older page of changes', () => {
  it('comes, and finds the session over as a round does', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    expect(await app.history(G)).toEqual({ more: false });
    for (let n = 1; n < 150; n += 1)
      world.server.putBill(G, uuid('thing', n), bill(uuid('thing', n), [seat(1), seat(2)]));
    const next = new World();
    try {
      for (const [id, group] of world.server.groups) next.server.groups.set(id, group);
      next.server.limits.history = 10;
      const fresh = await next.started();
      expect(await fresh.history(G)).toEqual({ more: true });
      next.session = null;
      expect(await fresh.history(G)).toEqual({ problem: 'signed_out' });
      expect(fresh).toMatchObject({ phase: 'signed_out', reason: 'expired' });
    } finally {
      await next.end();
    }
  });
});
