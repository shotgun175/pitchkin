import type { OpResult, SyncReply, SyncRequest } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import type { Reply } from '../../../src/lib/sync/ports';
import { dueAt } from '../../../src/lib/sync/schedule';
import { addBill, bill, G, seat, uuid } from './helpers/make';
import {
  addShared,
  ANA,
  BRUNO,
  copyOf,
  edited,
  hasOps,
  Phone,
  truthOf,
  type,
  world,
  type Request,
} from './helpers/phone';
import { LedgerServer, problem } from './helpers/server';

const HOUR = 3_600_000;

/** An answer as loose data, to break it. */
type Loose = Record<string, unknown>;

/** Everything a phone keeps but its waits and how often an item was tried. */
async function kept(phone: Phone): Promise<unknown> {
  const tables = JSON.parse(phone.memory.dump()) as Record<string, unknown>;
  const { nextAt, backoff, ...meta } = await phone.memory.meta();
  expect([nextAt, backoff].every(Number.isSafeInteger)).toBe(true);
  const outbox = (await phone.memory.outbox()).map((item) => ({ ...item, tries: 0 }));
  return { ...tables, meta, outbox };
}

/** Changes every answer to a sync, or to a page of a load. */
function breaking(phone: Phone, path: 'sync' | 'bootstrap', change: (body: Loose) => void): void {
  phone.after = (r, reply) =>
    r.path.includes(path) ? edited(reply, (body) => change(body as unknown as Loose)) : reply;
}

/** Runs a phone for a time as the app does, asking every 30 seconds whether a round is due. */
async function ticking(phone: Phone, ms: number): Promise<number> {
  const before = phone.requests.length;
  const end = phone.clock.now() + ms;
  while (phone.clock.now() < end) {
    if (dueAt(await phone.memory.meta(), 'tick', phone.clock.now()) <= phone.clock.now())
      await phone.client.sync().catch(() => undefined);
    phone.clock.advance(30_000);
  }
  return phone.requests.length - before;
}

describe('an answer that is only half right', () => {
  const event = { seq: 1, kind: 'device.signin', payload: null, at: 1 };
  const account = { seq: 1, rev: 1, more: false, events: [], set: null };
  const row = (body: Loose): Record<string, unknown> => (body['groups'] as Loose[])[0] as Loose;
  const setting =
    (key: string, value: unknown) =>
    (body: Loose): void => {
      row(body)[key] = value;
    };
  const having =
    (key: string, value: unknown) =>
    (body: Loose): void => {
      Object.assign(body, { [key]: value });
    };
  const resulting = (result: object) => having('results', [{ id: uuid('op', 1), ...result }]);

  const rows: [string, (body: Loose) => void][] = [
    ['names nobody', having('me', null)],
    ['has an empty tag', having('me', { ...ANA, tag: '' })],
    ['has an account that is no id', having('me', { ...ANA, account: 'ana' })],
    ['has no word on the account', having('account', undefined)],
    ['has an account without events', having('account', { ...account, events: undefined })],
    ['has an account at a seq of text', having('account', { ...account, seq: 'x' })],
    ['has an account at a rev that is not whole', having('account', { ...account, rev: 1.5 })],
    [
      'has events without a place',
      having('account', { ...account, events: [{ ...event, seq: '1' }] }),
    ],
    ['has an event of no kind', having('account', { ...account, events: [{ ...event, kind: 1 }] })],
    ['has an account that has half a set', having('account', { ...account, set: { profile: {} } })],
    [
      'has the set of another account',
      having('account', {
        ...account,
        set: {
          profile: {
            id: BRUNO.account,
            name: 'Bruno',
            email: null,
            role: 'member',
            currency: 'USD',
            locale: 'en',
            time_zone: null,
          },
          contacts: [],
          contact_seats: [],
          blocks: [],
          invites: [],
        },
      }),
    ],
    ['has a group whose id is none', setting('g', 'nonsense')],
    ['has a group whose id is a number', setting('g', 5)],
    ['has a group without a name to go by', setting('seat', undefined)],
    ['has a head of text', setting('head_seq', 'many')],
    ['has a head no number can hold', setting('head_seq', 1e300)],
    ['has a head below 0', setting('head_seq', -1)],
    ['has no epoch', setting('epoch', undefined)],
    ['has a group without a revision', setting('rev', null)],
    ['has no balances', setting('balances', null)],
    ['has balances of text', setting('balances', { USD: { [seat(1)]: '5' } })],
    ['has balances in a list', setting('balances', { USD: [5] })],
    ['has a link of a number', setting('link_secret', 5)],
    ['has a group deleted at no time', setting('deleted_at', 'today')],
    ['has a gone group that is none', having('gone', [{ g: 'nonsense', why: 'removed' }])],
    ['has a gone group without a reason', having('gone', [{ g: G }])],
    ['has a result without an id', having('results', [{ status: 200, seq: 4, rev: 1 }])],
    ['has a landed op without a place', resulting({ status: 200 })],
    ['has a conflict without its ops', resulting({ status: 409, code: 'conflict', head: null })],
    ['has a conflict of no head', resulting({ status: 409, code: 'conflict', since: [] })],
    ['has a refusal without a reason', resulting({ status: 422, code: 'rejected' })],
    [
      'has issues that are no list',
      resulting({ status: 422, code: 'rejected', reason: 'invalid', issues: 'x' }),
    ],
    ['has a limit without an end', resulting({ status: 429, code: 'daily_cap' })],
    [
      'has a limit with an end of text',
      resulting({ status: 429, code: 'daily_cap', retry_after: '60' }),
    ],
    ['has settings without a key', having('config', { min_version: '0.0.0' })],
    [
      'has notices that are no list',
      (body) => Object.assign(body['config'] as Loose, { notices: 'x' }),
    ],
    ['does not say whether there is more', having('more', 1)],
    ['has groups that are no list', having('groups', { 0: {} })],
  ];

  it.each(rows)('that %s stores nothing, and the phone goes on after it', async (_name, change) => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
    const before = await kept(phone);
    breaking(phone, 'sync', change);
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(await kept(phone)).toEqual(before);
    const { nextAt, backoff } = await phone.memory.meta();
    expect(backoff).toBe(1);
    expect(nextAt - phone.clock.now()).toBeGreaterThanOrEqual(2_500);

    phone.after = (_r, reply) => reply;
    phone.clock.advance(HOUR);
    expect((await phone.client.sync()).status).toBe('done');
    expect(await phone.memory.outbox()).toEqual([]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('is read by its version first, whatever else a newer server sends', async () => {
    const { server, phone } = world();
    server.config = { ...server.config, min_version: '2.0.0' };
    breaking(phone, 'sync', (body) => having('groups', 'elsewhere')(body));
    expect((await phone.client.sync()).status).toBe('refresh');
    expect(await phone.memory.groups()).toEqual([]);
  });

  it('may say what this version has no words for', async () => {
    const { phone } = world();
    await phone.client.sync();
    breaking(phone, 'sync', (body) => {
      Object.assign(body, {
        extra: 1,
        account: { ...account, events: [{ ...event, kind: 'new' }] },
      });
      Object.assign(row(body), { extra: 1, kind: 'new' });
    });
    expect((await phone.client.sync()).status).toBe('done');
    expect((await phone.memory.group(G))?.member.kind).toBe('new');
  });

  const first = (body: Loose): Record<string, unknown> => body['first'] as Loose;
  const pages: [string, (body: Loose) => void][] = [
    ['a head below 0', having('head_seq', -1)],
    ['an epoch below 0', having('epoch', -1)],
    ['a next page that is no id', having('after', '../..')],
    ['balances of text', (body) => Object.assign(first(body), { balances: { USD: 'x' } })],
    [
      'a name without a text',
      (body) => Object.assign((first(body)['seats'] as Loose[])[0] as Loose, { name: 5 }),
    ],
    [
      'a name without an id',
      (body) => Object.assign((first(body)['seats'] as Loose[])[0] as Loose, { id: 5 }),
    ],
    [
      'a name at no place',
      (body) => Object.assign((first(body)['seats'] as Loose[])[0] as Loose, { last_seq: null }),
    ],
  ];
  it.each(pages)('that is a page with %s stores nothing', async (_name, change) => {
    const { server, phone } = world();
    server.limits.boot = 1;
    for (const n of [8, 9])
      server.putBill(G, uuid('thing', n), bill(uuid('thing', n), [seat(1), seat(2)]));
    breaking(phone, 'bootstrap', change);
    await phone.client.sync();
    expect(await phone.memory.group(G)).toMatchObject({ loading: '', cursor: 0 });
    expect(await phone.memory.entities(G)).toEqual([]);
    phone.after = (_r, reply) => reply;
    phone.clock.advance(HOUR);
    await phone.client.sync();
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });
});

describe('something thrown in a round', () => {
  it('while an answer is folded is a failure like any other', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
    const { seats } = phone.store;
    phone.store.seats = () => Promise.reject(new Error('unreadable'));
    expect((await phone.client.sync()).status).toBe('waiting');
    expect((await phone.memory.meta()).backoff).toBe(1);
    phone.store.seats = seats;
    await phone.client.sync();
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('by the store when it takes no more is passed on, once the wait is set', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
    const { commit } = phone.store;
    phone.store.commit = async (c) => {
      if (c.groups !== undefined) throw new Error('full');
      await commit(c);
    };
    await expect(phone.client.sync()).rejects.toThrow('full');
    const { nextAt, backoff } = await phone.memory.meta();
    expect(backoff).toBe(1);
    expect(nextAt).toBeGreaterThan(phone.clock.now());
    // The next one is not stopped by a lock that was never given back.
    phone.store.commit = commit;
    expect((await phone.client.sync()).status).toBe('done');
  });

  it('is what it was, also when the store takes nothing at all', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.store.commit = () => Promise.reject(new Error('full'));
    await expect(phone.client.sync()).rejects.toThrow('full');
  });
});

describe('a round that gets nowhere', () => {
  const withoutResults = (phone: Phone): void =>
    breaking(phone, 'sync', (body) => {
      const { groups } = body as unknown as SyncReply;
      Object.assign(body, { results: [], ops: [] });
      for (const row of groups) row.head_seq = 3;
      for (const row of groups) row.balances = {};
    });

  it('leaves an op alone that gets no answer', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    withoutResults(phone);
    phone.requests.length = 0;
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(phone.requests.length).toBeLessThanOrEqual(4);
    phone.requests.length = 0;
    await ticking(phone, HOUR);
    // It is left alone longer each time, and the pulls go on.
    expect(phone.requests.filter(hasOps).length).toBeLessThanOrEqual(12);
    expect(phone.requests.length).toBeLessThanOrEqual(120 + 12);
  });

  it('ends for a change made at once too', async () => {
    const { phone } = world();
    await phone.client.sync();
    withoutResults(phone);
    phone.requests.length = 0;
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'waiting' });
    expect(phone.requests.length).toBeLessThanOrEqual(4);
  });

  it('ends when the account always has more events, and none of them later', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.requests.length = 0;
    breaking(phone, 'sync', (body) => {
      const events = [{ seq: 1, kind: 'device.signin', payload: null, at: 1 }];
      Object.assign(body, { account: { seq: 1, rev: 1, more: true, events, set: null } });
    });
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(phone.requests.length).toBeLessThanOrEqual(4);
  });

  it('goes on for as long as the events move', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.requests.length = 0;
    let seq = 1;
    breaking(phone, 'sync', (body) => {
      seq += 1;
      const events = [{ seq, kind: 'device.signin', payload: null, at: 1 }];
      Object.assign(body, { account: { seq, rev: 1, more: seq < 9, events, set: null } });
    });
    expect((await phone.client.sync()).status).toBe('done');
    expect(phone.requests).toHaveLength(8);
    expect((await phone.memory.meta()).accountSeq).toBe(9);
  });

  it('ends when a group is to be loaded again and again', async () => {
    const { phone } = world();
    breaking(phone, 'sync', (body) => {
      for (const row of (body as unknown as SyncReply).groups) row.epoch = 9;
    });
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(phone.reads).toHaveLength(2);
  });

  it('ends then for a change made at once too, which landed', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.requests.length = 0;
    breaking(phone, 'sync', (body) => {
      for (const row of (body as unknown as SyncReply).groups) row.epoch = 9;
    });
    expect(await phone.client.sendNow(addBill(1))).toMatchObject({ result: { status: 200 } });
    expect(phone.reads).toHaveLength(2);
  });

  it('ends soon when the answers are of two people in turn', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.requests.length = 0;
    phone.before = () => {
      phone.session = phone.session === ANA ? BRUNO : ANA;
      return null;
    };
    await phone.client.sync();
    expect(phone.requests.length).toBeLessThanOrEqual(5);
  });

  it('is not one that asks for many groups in turn, with nothing new in any', async () => {
    const server = new LedgerServer();
    const ids = [1, 2, 3, 4, 5, 6].map((n) => uuid('group', n));
    for (const g of ids) addShared(server, g);
    const phone = new Phone(server, ANA);
    await phone.client.sync();
    phone.before = (r) =>
      r.path === '/api/sync' && Object.keys((r.body as SyncRequest).cursors).length > 0
        ? problem(500, 'internal')
        : null;
    for (let n = 0; n < 6; n += 1) await phone.client.sync();
    phone.before = () => null;
    phone.clock.advance(HOUR);
    phone.requests.length = 0;
    expect((await phone.client.sync()).status).toBe('done');
    expect(phone.syncs.map(({ cursors }) => Object.keys(cursors).length)).toEqual([
      1, 1, 1, 1, 1, 1,
    ]);
  });
});

describe('a server that names its own wait', () => {
  /** The seconds a phone waits after a round that ended with an answer to every request like this. */
  async function waited(match: string, reply: Reply): Promise<number> {
    const { phone } = world();
    await phone.client.sync();
    const [group] = await phone.memory.groups();
    if (match === 'bootstrap' && group !== undefined)
      await phone.memory.commit({ groups: [{ ...group, loading: '' }] });
    phone.before = (r: Request) => (r.path.includes(match) ? reply : null);
    expect((await phone.client.sync()).status).not.toBe('done');
    const meta = await phone.memory.meta();
    const now = phone.clock.now();
    // The clock of the phone was not set back, so nothing starts before.
    for (const trigger of ['open', 'change'] as const)
      expect(dueAt(meta, trigger, now)).toBe(meta.nextAt);
    return (meta.nextAt - now) / 1_000;
  }

  it.each([
    ['sync', 503, 'quota_exhausted'],
    ['sync', 503, 'upstream_unavailable'],
    ['sync', 500, 'internal'],
    ['sync', 429, 'rate_limited'],
    ['sync', 503, 'maintenance'],
    ['bootstrap', 503, 'quota_exhausted'],
    ['bootstrap', 429, 'rate_limited'],
    ['bootstrap', 503, 'maintenance'],
  ])('is not asked before it is over (%s, %i %s)', async (path, status, code) => {
    const seconds = await waited(path, problem(status, code, { retryAfter: 72_000 }));
    expect(seconds).toBeGreaterThan(72_000);
    expect(seconds).toBeLessThan(72_600);
  });

  it.each([86_400, 88_000, 1e12, Number.POSITIVE_INFINITY])(
    'is believed for a day at most (%d)',
    async (retryAfter) => {
      for (const reply of [
        problem(503, 'quota_exhausted', { retryAfter }),
        problem(429, 'rate_limited', { retryAfter }),
        problem(503, 'maintenance', { retryAfter }),
      ]) {
        const seconds = await waited('sync', reply);
        expect(seconds).toBeGreaterThan(86_400);
        expect(seconds).toBeLessThan(87_000);
      }
    },
  );

  it('is not asked all day by a phone with bills to send, which still hears the news', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2));
    phone.before = (r) =>
      hasOps(r) ? problem(503, 'quota_exhausted', { retryAfter: 72_000 }) : null;
    server.addName(G, seat(7), 'Chandra');
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    phone.clock.advance(71_999_000);
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs.map(({ ops }) => ops.length)).toEqual([0]);
    phone.clock.advance(601_000);
    phone.before = () => null;
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
  });

  it('is believed for a day at most for one op too', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.after = (r, reply) =>
      hasOps(r)
        ? edited(reply, (body) => {
            const [id = ''] = (r.body as SyncRequest).ops.map((op) => op.id);
            const result: OpResult = { id, status: 429, code: 'daily_cap', retry_after: 1e12 };
            Object.assign(body, { results: [result], ops: [] });
            for (const row of body.groups) Object.assign(row, { head_seq: 3, balances: {} });
          })
        : reply;
    await phone.client.sync();
    phone.after = (_r, reply) => reply;
    phone.clock.advance(24 * HOUR - 1_000);
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs.map(({ ops }) => ops.length)).toEqual([0]);
    phone.clock.advance(601_000);
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
  });

  it('is asked to the second after a wait of less than an hour', async () => {
    const seconds = await waited('sync', problem(429, 'rate_limited', { retryAfter: 3_599 }));
    expect(seconds).toBe(3_599);
  });
});

describe('the search for a group that makes a pull fail', () => {
  /** A phone in some groups, in each of which something happened since. */
  async function inGroups(
    count: number,
  ): Promise<{ server: LedgerServer; phone: Phone; ids: string[] }> {
    const server = new LedgerServer();
    const ids = Array.from({ length: count }, (_, n) => uuid('group', n + 1));
    for (const g of ids) addShared(server, g);
    const phone = new Phone(server, ANA);
    do phone.clock.advance(HOUR);
    while ((await phone.client.sync()).status !== 'done' || (await isLoading(phone)));
    for (const g of ids) server.addName(g, seat(7), 'Chandra');
    phone.requests.length = 0;
    return { server, phone, ids };
  }

  const isLoading = async (phone: Phone): Promise<boolean> =>
    (await phone.memory.groups()).some(({ loading }) => loading !== null);

  /** Has every request fail that asks for one of these groups. */
  function failing(phone: Phone, bad: readonly string[]): void {
    phone.before = (r) =>
      r.path === '/api/sync' && bad.some((g) => g in (r.body as SyncRequest).cursors)
        ? problem(500, 'internal')
        : null;
  }

  it('sends eight requests in a round, and goes on in the next', async () => {
    const { server, phone, ids } = await inGroups(60);
    failing(phone, ids);
    const rounds: number[] = [];
    for (let n = 0; n < 40; n += 1) {
      phone.requests.length = 0;
      expect((await phone.client.sync()).status).toBe('waiting');
      rounds.push(phone.requests.length);
      if (n > 0 && phone.requests.length === 1) break;
      phone.clock.advance(1_000);
    }
    expect(Math.max(...rounds)).toBeLessThanOrEqual(10);
    // Every group was asked for by itself, and none of them is asked for now.
    expect(rounds.reduce((sum, n) => sum + n, 0)).toBeGreaterThan(120);
    expect(rounds.length).toBeLessThan(40);
    failing(phone, []);
    phone.clock.advance(HOUR);
    for (let n = 0; n < 3; n += 1) await phone.client.sync();
    for (const g of ids) expect(await copyOf(phone, g)).toEqual(truthOf(server, g));
  });

  it('waits between two such rounds, and sends what was typed in every one', async () => {
    const { server, phone, ids } = await inGroups(60);
    const bad = ids[37] as string;
    failing(phone, [bad]);
    await phone.client.sync();
    await phone.client.sync();
    expect((await phone.memory.meta()).backoff).toBe(2);
    await type(
      phone,
      addBill(1, undefined, { g: ids[3] as string }),
      addBill(2, undefined, { g: bad }),
    );
    for (let n = 0; n < 3; n += 1) await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    for (const g of ids) if (g !== bad) expect(await copyOf(phone, g)).toEqual(truthOf(server, g));
    // The bill in the group that is left alone went out without a pull of it, and it shows.
    expect(await phone.memory.entity(bad, uuid('thing', 2))).toMatchObject({ rev: 1 });
  });

  it('starts also when a bill waits in the queue, in that group or in another', async () => {
    for (const n of [0, 1]) {
      const { server, phone, ids } = await inGroups(3);
      const [bad = ''] = ids;
      failing(phone, [bad]);
      await type(phone, addBill(1, undefined, { g: ids[n] as string }));
      for (let round = 0; round < 3; round += 1) await phone.client.sync();
      expect((await phone.client.sync()).status).toBe('waiting');
      expect(await phone.memory.outbox()).toEqual([]);
      for (const g of ids.slice(1)) expect(await copyOf(phone, g)).toEqual(truthOf(server, g));
    }
  });

  it('is not begun again by changes made at once', async () => {
    const { server, phone, ids } = await inGroups(3);
    const [bad = '', good = '', other = ''] = ids;
    failing(phone, [bad]);
    for (let n = 1; n <= 3; n += 1) {
      await phone.client.sync();
      await phone.client.sendNow(addBill(n, undefined, { g: good }));
      phone.clock.advance(60_000);
    }
    expect(await copyOf(phone, other)).toEqual(truthOf(server, other));
  });

  it('does not keep a change from being made at once in that group', async () => {
    const { phone, ids } = await inGroups(3);
    const [bad = ''] = ids;
    failing(phone, [bad]);
    for (let round = 0; round < 3; round += 1) await phone.client.sync();
    const answer = await phone.client.sendNow(addBill(1, undefined, { g: bad }));
    expect(answer).toMatchObject({ result: { status: 200 } });
  });
});
