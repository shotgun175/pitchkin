import type { OpResult, SyncReply, SyncRequest } from '@pitchkin/engine';
import { describe, expect, it, vi } from 'vitest';
import type { SyncOutcome } from '../../../src/lib/sync/round';
import { dropQueued } from '../../../src/lib/sync/outbox';
import type { Reply } from '../../../src/lib/sync/ports';
import { dueAt } from '../../../src/lib/sync/schedule';
import type { Commit } from '../../../src/lib/sync/types';
import { viewGroup } from '../../../src/lib/sync/view';
import { addBill, bill, G, seat, uuid } from './helpers/make';
import {
  addShared,
  copyOf,
  edited,
  hasOps,
  Phone,
  truthOf,
  type,
  world,
  type Request,
} from './helpers/phone';
import { problem, type LedgerServer } from './helpers/server';

// Some of these go through a day of the app in steps of half a minute.
vi.setConfig({ testTimeout: 60_000 });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const G2 = uuid('group', 2);
const FIRST = `/api/groups/${G}/bootstrap`;

/** Runs a phone for a time as the app does, asking every 30 seconds whether a round is due. */
async function ticking(phone: Phone, ms: number): Promise<SyncOutcome[]> {
  const outcomes: SyncOutcome[] = [];
  const end = phone.clock.now() + ms;
  while (phone.clock.now() < end) {
    if (dueAt(await phone.memory.meta(), 'tick', phone.clock.now()) <= phone.clock.now())
      outcomes.push(await phone.client.sync());
    phone.clock.advance(30_000);
  }
  return outcomes;
}

/** The requests with ops that a phone sent. */
const sends = (phone: Phone): Request[] => phone.requests.filter(hasOps);

/** Has the server answer each op as a test says, and take none of them. */
function answering(server: LedgerServer, phone: Phone, of: (id: string) => object | null): void {
  phone.before = (r): Reply | null => {
    if (!hasOps(r)) return null;
    const { ops, ...rest } = r.body as SyncRequest;
    const refused = ops.flatMap(({ id }) => {
      const result = of(id);
      return result === null ? [] : [{ id, ...result } as OpResult];
    });
    if (refused.length === 0) return null;
    const taken = ops.filter(({ id }) => !refused.some((result) => result.id === id));
    const reply = server.handle(phone.session, { ...r, body: { ...rest, ops: taken } });
    return edited(reply, (body) => void body.results.push(...refused));
  };
}

/** A phone that is up to date, with some bills typed since. */
async function typed(count: number): Promise<{ server: LedgerServer; phone: Phone }> {
  const { server, phone } = world();
  await phone.client.sync();
  await type(phone, ...Array.from({ length: count }, (_, i) => addBill(i + 1)));
  phone.requests.length = 0;
  return { server, phone };
}

describe('a server that takes no ops for now', () => {
  it('is not asked more than it said, and the phone still hears the news', async () => {
    const { server, phone } = await typed(40);
    phone.before = (r) =>
      hasOps(r) ? problem(503, 'quota_exhausted', { retryAfter: 3_600 }) : null;
    server.addName(G, seat(7), 'Chandra');
    const [first] = await ticking(phone, 60_000);
    expect(first?.status).toBe('waiting');
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    expect(sends(phone)).toHaveLength(1);

    const outcomes = await ticking(phone, DAY);
    expect(new Set(outcomes.map(({ status }) => status))).toEqual(new Set(['waiting']));
    expect(sends(phone).length).toBeLessThanOrEqual(25);
    expect(phone.requests.length).toBeLessThanOrEqual(534 + 2_880);
    expect(await phone.memory.outbox()).toHaveLength(40);
    expect((await phone.memory.meta()).backoff).toBe(0);

    // None of the bills was to blame, so all of them go out together.
    phone.before = () => null;
    phone.clock.advance(HOUR + 600_000);
    phone.requests.length = 0;
    expect((await phone.client.sync()).status).toBe('done');
    expect(sends(phone)).toHaveLength(1);
    expect(await phone.memory.outbox()).toEqual([]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('is asked again after midnight when the quota is used up and it names no time', async () => {
    const { phone } = await typed(2);
    phone.before = (r) => (hasOps(r) ? problem(503, 'quota_exhausted') : null);
    const left = DAY - (phone.clock.now() % DAY);
    await ticking(phone, left - 60_000);
    expect(sends(phone)).toHaveLength(1);
    phone.before = () => null;
    await ticking(phone, 720_000);
    expect(await phone.memory.outbox()).toEqual([]);
  });

  it('is asked twice in a round, then less and less often, when it names no time', async () => {
    const { server, phone } = await typed(8);
    phone.before = (r) => (hasOps(r) ? problem(500, 'internal') : null);
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(sends(phone)).toHaveLength(2);
    // Another round at once pulls, and sends nothing.
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(sends(phone)).toHaveLength(2);

    server.addName(G, seat(7), 'Chandra');
    await ticking(phone, 60_000);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    await ticking(phone, DAY);
    // Two for each of the 288 waits of five minutes in a day, and a few before the waits are that long.
    expect(sends(phone).length).toBeLessThanOrEqual(2 * 288 + 14);
    // The pulls of the day, and one after each send.
    expect(phone.requests.length).toBeLessThanOrEqual(2_880 + 3 * 288 + 14);
    expect(await phone.memory.outbox()).toHaveLength(8);
    phone.before = () => null;
    await ticking(phone, 2 * HOUR);
    expect(await phone.memory.outbox()).toEqual([]);
  });

  it('waits from the start again once it took something', async () => {
    const { phone } = await typed(1);
    phone.before = (r) => (hasOps(r) ? problem(500, 'internal') : null);
    await ticking(phone, 20 * 60_000);
    phone.before = () => null;
    await ticking(phone, 2 * HOUR);
    expect(await phone.memory.outbox()).toEqual([]);

    await type(phone, addBill(2), addBill(3));
    phone.before = (r) => (hasOps(r) ? problem(500, 'internal') : null);
    await phone.client.sync();
    phone.requests.length = 0;
    phone.clock.advance(8_000);
    await phone.client.sync();
    expect(sends(phone).length).toBeGreaterThan(0);
  });

  it('is not sent the queue either after it refused a change made at once', async () => {
    const { phone } = await typed(1);
    phone.before = (r) =>
      hasOps(r) ? problem(503, 'quota_exhausted', { retryAfter: 3_600 }) : null;
    expect(await phone.client.sendNow(addBill(9))).toEqual({ problem: 'quota_exhausted' });
    phone.requests.length = 0;
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(sends(phone)).toEqual([]);
  });

  it('is not waited for when the clock was set back', async () => {
    const { phone } = await typed(2);
    phone.before = (r) =>
      hasOps(r) ? problem(503, 'quota_exhausted', { retryAfter: 80_000 }) : null;
    await phone.client.sync();
    phone.clock.advance(-30 * DAY);
    // A new wait counts from the new time, and is not lost behind the old one.
    await phone.client.sendNow(addBill(9));
    phone.requests.length = 0;
    phone.clock.advance(HOUR);
    await phone.client.sync();
    expect(sends(phone)).toEqual([]);
    phone.before = () => null;
    phone.clock.advance(DAY);
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
  });

  it('is asked again for a group, whatever the clock said when it was left alone', async () => {
    const { server, phone } = await typed(0);
    const [group] = await phone.memory.groups();
    if (group !== undefined) await phone.memory.commit({ groups: [{ ...group, loading: '' }] });
    phone.before = (r) =>
      r.path === FIRST ? problem(429, 'daily_cap', { retryAfter: 80_000 }) : null;
    await phone.client.sync();
    phone.before = () => null;
    phone.clock.advance(-30 * DAY);
    await phone.client.sync();
    expect((await phone.memory.group(G))?.loading).toBeNull();
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('is not asked sooner because it named a shorter wait too', async () => {
    const { server, phone } = await typed(2);
    answering(server, phone, (id) => ({
      status: 429,
      code: 'daily_cap',
      retry_after: id === uuid('op', 1) ? 7_200 : 100,
    }));
    await phone.client.sync();
    phone.requests.length = 0;
    phone.clock.advance(HOUR);
    await phone.client.sync();
    expect(sends(phone)).toEqual([]);
  });

  it('is asked less and less often, however many bills wait', async () => {
    const { phone } = await typed(40);
    phone.before = (r) => (hasOps(r) ? problem(500, 'internal') : null);
    await ticking(phone, HOUR);
    // Waits of 5, 10, 20 ... 300 seconds, with two requests after each.
    expect(sends(phone).length).toBeLessThanOrEqual(2 * 19);
  });
});

describe('an item that an answer leaves as it was', () => {
  it.each<[string, object | null]>([
    ['not found, in a group that is there', { status: 404, code: 'not_found' }],
    ['a status of a later version', { status: 423, code: 'locked' }],
  ])('goes out twice in a round, and the others go on (%s)', async (_name, result) => {
    const { server, phone } = await typed(3);
    answering(server, phone, (id) => (id === uuid('op', 2) ? result : null));
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(sends(phone)).toHaveLength(2);
    expect((await phone.memory.outbox()).map(({ id, reason }) => [id, reason])).toEqual([
      [uuid('op', 2), null],
    ]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));

    await ticking(phone, DAY);
    // An hour apart in the end.
    expect(sends(phone).length).toBeLessThanOrEqual(64);
    phone.before = () => null;
    await ticking(phone, 2 * HOUR);
    expect(await phone.memory.outbox()).toEqual([]);
  });
});

describe('a round that is not done', () => {
  it('says so when it stops at its limit', async () => {
    const { server, phone } = await typed(0);
    server.limits.rows = 1;
    for (let n = 1; n <= 60; n += 1) server.addName(G, seat(10 + n), 'Chandra');
    expect((await phone.client.sync()).status).toBe('waiting');
    const { nextAt, backoff } = await phone.memory.meta();
    // Nothing went wrong, so the next one may follow at once.
    expect([nextAt - phone.clock.now(), backoff]).toEqual([2_000, 0]);
    expect((await phone.client.sync()).status).toBe('done');
  });

  it('says so while a bill waits for the limit of the day', async () => {
    const { server, phone } = await typed(1);
    answering(server, phone, () => ({ status: 429, code: 'daily_cap', retry_after: 7_200 }));
    expect((await phone.client.sync()).status).toBe('waiting');
    expect((await phone.client.sync()).status).toBe('waiting');
  });

  it('is done when what is left can never go out by itself', async () => {
    const { server, phone } = await typed(2);
    answering(server, phone, () => ({ status: 403, code: 'forbidden' }));
    expect((await phone.client.sync()).status).toBe('done');
    expect(await phone.memory.outbox()).toHaveLength(2);
  });
});

describe('a group whose sums stay off', () => {
  /** Has the server say balances that are not those of the rows, wherever it says them. */
  function off(phone: Phone, by: number): void {
    const balances = { USD: { [seat(1)]: by, [seat(2)]: -by } };
    phone.after = (_r, reply) => {
      if (reply.kind !== 'ok') return reply;
      const body = JSON.parse(JSON.stringify(reply.body)) as Partial<SyncReply> & {
        first?: { balances: unknown };
      };
      for (const row of body.groups ?? []) row.balances = balances;
      if (body.first) body.first.balances = balances;
      return { kind: 'ok', body };
    };
  }

  it('loads once, shows what the server says, and goes on with the news', async () => {
    const { server, phone } = await typed(0);
    off(phone, 5);
    phone.start();
    server.addName(G, seat(7), 'Chandra');
    expect((await phone.client.sync()).status).toBe('done');
    expect(phone.reads).toEqual([FIRST]);
    expect(await phone.memory.group(G)).toMatchObject({ sums: 'off', loading: null });

    for (let n = 0; n < 5; n += 1) {
      server.putBill(G, uuid('thing', 20 + n), bill(uuid('thing', 20 + n), [seat(1), seat(2)]));
      expect((await phone.client.sync()).status).toBe('done');
      // Also after a restart, and for the rest of the day.
      if (n === 2) phone.start();
    }
    expect(phone.reads).toEqual([FIRST]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    const view = await viewGroup(phone.memory, G);
    expect(view?.balances).toEqual({ USD: { [seat(1)]: 5, [seat(2)]: -5 } });
    // It is told of once.
    const told = phone.syncs.flatMap(({ diag }) => (diag === null ? [] : [diag]));
    expect(told).toEqual([{ csp: 0, dirs: {}, sums: 1 }]);
  });

  it('is well again once the two agree, and loads for the next difference', async () => {
    const { server, phone } = await typed(0);
    off(phone, 5);
    phone.start();
    await phone.client.sync();
    phone.after = (_r, reply) => reply;
    server.addName(G, seat(7), 'Chandra');
    await phone.client.sync();
    expect(await phone.memory.group(G)).toMatchObject({ sums: 'ok', loading: null });
    phone.requests.length = 0;
    off(phone, 7);
    server.addName(G, seat(8), 'Dora');
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST]);
  });

  it('loads again at another epoch', async () => {
    const { server, phone } = await typed(0);
    const copy = server.copy();
    server.addName(G, seat(7), 'Chandra');
    off(phone, 5);
    await phone.client.sync();
    expect((await phone.memory.group(G))?.sums).toBe('off');
    phone.after = (_r, reply) => reply;
    server.restore(copy);
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.reads).toEqual([FIRST]);
    expect((await phone.memory.group(G))?.sums).toBe('ok');
  });
});

describe('a group whose load has to wait', () => {
  /** Sets a group to be loaded, and has the server refuse that for the day. */
  async function refused(): Promise<{ server: LedgerServer; phone: Phone }> {
    const { server, phone } = await typed(0);
    const [group] = await phone.memory.groups();
    if (group !== undefined) await phone.memory.commit({ groups: [{ ...group, loading: '' }] });
    phone.before = (r) =>
      r.path === FIRST ? problem(429, 'daily_cap', { retryAfter: 7_200 }) : null;
    return { server, phone };
  }

  it('goes on taking what happens into its old copy', async () => {
    const { server, phone } = await refused();
    server.addName(G, seat(7), 'Chandra');
    expect((await phone.client.sync()).status).toBe('waiting');
    server.addName(G, seat(8), 'Dora');
    await phone.client.sync();
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    expect((await phone.memory.group(G))?.loading).toBe('');
    expect(phone.reads).toEqual([FIRST]);

    phone.before = () => null;
    phone.clock.advance(3 * HOUR);
    expect((await phone.client.sync()).status).toBe('done');
    expect(phone.reads).toEqual([FIRST, FIRST]);
    expect((await phone.memory.group(G))?.loading).toBeNull();
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('takes nothing of another epoch into it', async () => {
    const { server, phone } = await refused();
    const before = await copyOf(phone, G);
    const copy = server.copy();
    server.addName(G, seat(7), 'Chandra');
    server.restore(copy);
    server.addName(G, seat(8), 'Dora');
    await phone.client.sync();
    await phone.client.sync();
    expect(await copyOf(phone, G)).toEqual(before);
  });

  it('asks for no older history until the first page is there', async () => {
    const { phone } = await refused();
    await phone.client.sync();
    phone.requests.length = 0;
    expect(await phone.client.history(G)).toEqual({ problem: 'loading' });
    expect(phone.requests).toEqual([]);
  });
});

describe('a group whose pull keeps failing', () => {
  it('is asked for less and less often, and a load of it is another matter', async () => {
    const { server, phone } = await typed(0);
    server.broken.group = G;
    await ticking(phone, 6 * HOUR);
    const asked = phone.syncs.filter(({ cursors }) => G in cursors);
    // At first twice, then after 1, 2, 4 ... 60 minutes.
    expect(asked.length).toBeLessThanOrEqual(16);
    server.broken.group = null;
    server.addName(G, seat(7), 'Chandra');
    await ticking(phone, 1.5 * HOUR);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('is not asked for again because something landed in it', async () => {
    const { server, phone } = await typed(0);
    server.broken.group = G;
    await phone.client.sync();
    await phone.client.sync();
    phone.requests.length = 0;
    await type(phone, addBill(1));
    await phone.client.sync();
    expect(server.landed.has(uuid('op', 1))).toBe(true);
    expect(phone.syncs.filter(({ cursors }) => G in cursors)).toEqual([]);
  });
});

describe('what a round writes', () => {
  it('is only the groups that changed', async () => {
    const { server, phone } = await typed(0);
    addShared(server, G2);
    await phone.client.sync();
    const written: string[][] = [];
    const { commit } = phone.store;
    phone.store.commit = async (c: Commit) => {
      if (c.groups !== undefined && c.groups.length > 0) written.push(c.groups.map(({ id }) => id));
      await commit(c);
    };
    await phone.client.sync();
    expect(written).toEqual([]);
    server.addName(G2, seat(7), 'Chandra');
    await phone.client.sync();
    expect(written).toEqual([[G2]]);
  });
});

describe('what a round reads', () => {
  it('is no rows of a group in which nothing happened', async () => {
    const { server, phone } = await typed(0);
    let reads = 0;
    const { entities } = phone.store;
    phone.store.entities = (g) => {
      reads += 1;
      return entities(g);
    };
    await phone.client.sync();
    expect(reads).toBe(0);
    server.addName(G, seat(7), 'Chandra');
    await phone.client.sync();
    expect(reads).toBe(1);
  });
});

describe('an app that is too old', () => {
  /** A phone whose server wants a newer version, after it heard so. */
  async function tooOld(): Promise<{ server: LedgerServer; phone: Phone }> {
    const { server, phone } = await typed(1);
    server.config = { ...server.config, min_version: '2.0.0' };
    expect((await phone.client.sync()).status).toBe('refresh');
    phone.requests.length = 0;
    return { server, phone };
  }

  it('does not ask again every 30 seconds', async () => {
    const { phone } = await tooOld();
    const outcomes = await ticking(phone, HOUR - 60_000);
    expect(phone.requests).toEqual([]);
    expect(new Set(outcomes.map(({ status }) => status))).toEqual(new Set(['refresh']));
  });

  it('asks at once after the update', async () => {
    const { phone } = await tooOld();
    phone.version = '2.0.0';
    phone.start();
    expect((await phone.client.sync()).status).toBe('done');
    expect(await phone.memory.outbox()).toEqual([]);
    expect((await phone.memory.meta()).refresh).toBeNull();
  });

  it('does not wait for a clock that was set back', async () => {
    const { server, phone } = await tooOld();
    server.config = { ...server.config, min_version: '0.0.0' };
    phone.clock.advance(-30 * DAY);
    expect((await phone.client.sync()).status).toBe('done');
  });

  it('asks once an hour, for the server may take it back', async () => {
    const { server, phone } = await tooOld();
    await ticking(phone, DAY);
    expect(phone.requests.length).toBeLessThanOrEqual(24);
    server.config = { ...server.config, min_version: '0.0.0' };
    await ticking(phone, HOUR + 60_000);
    expect(await phone.memory.outbox()).toEqual([]);
  });
});

describe('an item taken back while a round runs', () => {
  it('is not sent when it was chosen and not on its way yet', async () => {
    const { server, phone } = await typed(2);
    const { outbox } = phone.store;
    let answer: unknown = null;
    phone.store.outbox = async () => {
      const items = await outbox();
      answer ??= await dropQueued(phone.memory, uuid('op', 1));
      return items;
    };
    await phone.client.sync();
    expect(answer).toEqual({ dropped: 1, mayHaveLanded: [] });
    expect(phone.syncs.flatMap(({ ops }) => ops.map(({ id }) => id))).toEqual([uuid('op', 2)]);
    expect(server.head(G, uuid('thing', 1))).toBeUndefined();
  });

  it('is told of when it was on its way, and comes back as the server has it', async () => {
    const { server, phone } = await typed(1);
    let answer: unknown = null;
    phone.after = (r, reply) => {
      if (hasOps(r)) answer = dropQueued(phone.memory, uuid('op', 1));
      return reply;
    };
    await phone.client.sync();
    expect(await answer).toEqual({ dropped: 1, mayHaveLanded: [uuid('op', 1)] });
    expect(await phone.memory.outbox()).toEqual([]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('is told of when the app was stopped before the answer', async () => {
    const { phone } = await typed(1);
    phone.after = () => {
      phone.commitsLeft = 0;
      return { kind: 'offline' };
    };
    await phone.client.sync().catch(() => undefined);
    phone.start();
    expect((await phone.memory.outbox())[0]?.tries).toBe(1);
    expect(await dropQueued(phone.memory, uuid('op', 1))).toEqual({
      dropped: 1,
      mayHaveLanded: [uuid('op', 1)],
    });
  });
});
