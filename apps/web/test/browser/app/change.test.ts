import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/lib/app/app.svelte';
import { type Reply } from '../../../src/lib/sync';
import { DexieStore } from '../../../src/lib/db/store';
import { addBill, bill, G, seat, uuid } from '../../node/sync/helpers/make';
import { ANA } from '../../node/sync/helpers/phone';
import { problem, World, edit, syncsGet } from './tab';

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

describe('a store that cannot say whether another tab asks who is here', () => {
  it('lets no change and no older page out, and says that it is for later', async () => {
    const app = await world.started();
    const other = await world.started();
    await other.enter(() => Promise.resolve({ ok: false, code: 'offline' }));
    vi.spyOn(DexieStore.prototype, 'meta').mockRejectedValue(new Error('no'));
    const { length } = world.requests;
    expect(await app.change(edit(1, 20))).toEqual({ ok: false, why: 'later' });
    expect(await app.history(G)).toEqual({ problem: 'busy' });
    expect(world.requests).toHaveLength(length);
    vi.restoreAllMocks();
  });
});

describe('an older page of changes', () => {
  it('comes, and finds the session over as a round does', async () => {
    const app = await world.started();
    await world.pass(5 * SECOND);
    expect(await app.history(G)).toEqual({ more: false });
    for (let n = 1; n < 25; n += 1)
      world.server.putBill(G, uuid('thing', n), bill(uuid('thing', n), [seat(1), seat(2)]));
    const next = new World();
    try {
      for (const [id, group] of world.server.groups) next.server.groups.set(id, group);
      // Pages of the real size would take 150 bills.
      next.server.limits.recent = 10;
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
