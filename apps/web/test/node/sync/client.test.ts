import {
  syncNames,
  type GoneReason,
  type GroupState,
  type OpRecord,
  type OpResult,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import type { LocalGroup, OutboxItem } from '../../../src/lib/sync/types';
import {
  addBill,
  addComment,
  addSeat,
  bill,
  createGroup,
  G,
  G2,
  local,
  member,
  queued,
  seat,
  seatView,
  TAG,
  uuid,
} from './helpers/make';
import {
  addShared,
  ANA,
  answers,
  copyOf,
  edited,
  GUEST,
  hasOps,
  Killed,
  Phone,
  truthOf,
  type,
  world,
} from './helpers/phone';
import { LedgerServer, problem, type Session } from './helpers/server';

/** What is left in a phone's queue, as ids of ops by their number, with the reasons. */
async function left(phone: Phone): Promise<[number, OutboxItem['reason']][]> {
  return (await phone.memory.outbox()).map(({ n, reason }) => [n, reason]);
}

/** Puts results in place of the server's own, for the requests that carry ops. */
function resulting(phone: Phone, make: (id: string) => OpResult): void {
  phone.before = (r) => {
    if (!hasOps(r)) return null;
    const { ops } = r.body as SyncRequest;
    const none = { ...r, body: { ...(r.body as SyncRequest), ops: [] } };
    const reply = (phone as unknown as { server: LedgerServer }).server.handle(phone.session, none);
    return edited(reply, (body) => {
      body.results = ops.map(({ id }) => make(id));
    });
  };
}

describe('a round', () => {
  it('brings everything of the account to a new phone', async () => {
    const { server, phone } = world();
    server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
    const outcome = await phone.client.sync();
    expect(outcome).toEqual({ status: 'done', discarded: 0, newOps: 0, gone: [] });
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    const meta = await phone.memory.meta();
    expect(meta.identity).toEqual(ANA);
    expect(meta.set?.profile.id).toBe(ANA.account);
    expect([meta.accountSeq, meta.accountRev]).toEqual([1, 1]);
    expect(meta.config).toEqual(server.config);
    expect(phone.syncs[0]).toEqual({
      tag: null,
      account: null,
      cursors: {},
      account_seq: null,
      account_rev: null,
      client_version: '1.0.0',
      ops: [],
      diag: null,
    });
  });

  it('says who it is and what it has from then on, and brings only what is new', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    const before = phone.syncs.length;
    server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
    expect(await phone.client.sync()).toMatchObject({ status: 'done', newOps: 1 });
    expect(phone.syncs.slice(before)).toMatchObject([
      { ...ANA, cursors: { [G]: 3 }, account_seq: 1, account_rev: 1 },
    ]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('sends what was typed, and the item goes when it lands', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addSeat(1, seat(3)), addBill(2, [seat(1), seat(3)]));
    await phone.client.sync();
    expect(await left(phone)).toEqual([]);
    expect(server.head(G, uuid('thing', 2))?.op_id).toBe(uuid('op', 2));
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('pulls before it sends when it does not know yet who it is', async () => {
    const server = new LedgerServer();
    const phone = new Phone(server, ANA);
    await type(phone, createGroup(1), addBill(2, [seat(1)]));
    await phone.client.sync();
    expect(phone.syncs[0]?.ops).toEqual([]);
    expect(phone.syncs[1]).toMatchObject({
      tag: TAG,
      ops: [{ k: 'group.create' }, { e: uuid('thing', 2) }],
    });
    expect(phone.syncs[1]?.cursors).toEqual({});
    expect(await left(phone)).toEqual([]);
    expect(phone.reads).toEqual([]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('pulls page after page', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    server.limits.rows = 3;
    for (let n = 1; n <= 8; n += 1) server.addName(G, seat(10 + n), 'Chandra');
    const before = phone.syncs.length;
    expect(await phone.client.sync()).toMatchObject({ newOps: 8 });
    expect(phone.syncs.slice(before).map(({ cursors }) => cursors[G])).toEqual([3, 6, 9]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('waits for the next page of a group that a page had no room for', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    await phone.client.sync();
    server.limits.rows = 1;
    for (const g of [G, G2]) for (const n of [7, 8]) server.addName(g, seat(n), 'Chandra');
    phone.requests.length = 0;
    expect((await phone.client.sync()).status).toBe('done');
    // It is not taken for a group with a hole in it, which would load from the start.
    expect(phone.reads).toEqual([]);
    for (const g of [G, G2]) expect(await copyOf(phone, g)).toEqual(truthOf(server, g));
  });

  it('does not ask for more when the server says so and sends nothing', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.requests.length = 0;
    phone.after = (_r, reply) => edited(reply, (body) => void (body.more = true));
    expect((await phone.client.sync()).status).toBe('done');
    expect(phone.requests).toHaveLength(1);
  });

  it('stops after 50 requests and goes on the next time', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    server.limits.rows = 1;
    for (let n = 1; n <= 60; n += 1) server.addName(G, seat(10 + n), 'Chandra');
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.requests).toHaveLength(50);
    await phone.client.sync();
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('is done by one tab at a time', async () => {
    const { phone } = world();
    const first = phone.client;
    const second = phone.start();
    const [one, two] = await Promise.all([first.sync(), second.sync()]);
    expect([one.status, two.status]).toEqual(['done', 'busy']);
    expect(phone.syncs.filter(({ tag }) => tag === null)).toHaveLength(1);
  });

  it('ends the same however often the app is stopped on the way', async () => {
    const make = async (): Promise<{ server: LedgerServer; phone: Phone }> => {
      const { server, phone } = world();
      server.limits.boot = 2;
      server.limits.rows = 3;
      for (let n = 10; n < 15; n += 1)
        server.putBill(G, uuid('thing', n), bill(uuid('thing', n), [seat(1), seat(2)], n));
      await type(phone, addSeat(1, seat(3)), addBill(2, [seat(1), seat(3)]), createGroup(3, G2));
      return { server, phone };
    };
    const whole = await make();
    await whole.phone.client.sync();
    const { commits } = whole.phone;
    expect(commits).toBeGreaterThan(4);
    const expected = JSON.parse(whole.phone.memory.dump()) as Record<string, unknown>;
    for (let stop = 0; stop < commits; stop += 1) {
      const { server, phone } = await make();
      phone.commitsLeft = stop;
      await expect(phone.client.sync()).rejects.toThrow(Killed);
      phone.start();
      expect((await phone.client.sync()).status).toBe('done');
      expect(JSON.parse(phone.memory.dump())).toEqual(expected);
      expect(server.need(G).ops).toHaveLength(whole.server.need(G).ops.length);
    }
  });

  it('asks for at most 500 groups at a time, and for every one of them', async () => {
    const server = new LedgerServer();
    for (let n = 1; n <= 501; n += 1) addShared(server, uuid('group', n));
    const phone = new Phone(server, ANA);
    await phone.memory.commit({ meta: { identity: ANA } });
    for (const [g] of server.groups) {
      const row = member(g, { head_seq: 3 });
      const { state } = server.head(g, g) as OpRecord;
      const at = { group: state as GroupState, groupAt: { rev: 1, seq: 1 } };
      const seats = [seatView(seat(1)), seatView(seat(2), { name: 'Bruno', last_seq: 3 })];
      await phone.memory.commit({
        groups: [local(g, { member: row, cursor: 3, ...at })],
        seats: [{ g, rows: seats }],
      });
    }
    server.addName(uuid('group', 1), seat(7), 'Chandra');
    server.addName(uuid('group', 501), seat(7), 'Chandra');
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs.map(({ cursors }) => Object.keys(cursors).length)).toEqual([500, 1]);
    expect(phone.reads).toEqual([]);
    for (const n of [1, 501]) {
      const g = uuid('group', n);
      expect(await copyOf(phone, g)).toEqual(truthOf(server, g));
    }
  });
});

describe('what an answer does to an item', () => {
  const rows: [string, Record<string, unknown>, OutboxItem['reason'] | 'gone'][] = [
    ['landed', { status: 200, seq: 4, rev: 1 }, 'gone'],
    ['landed before', { status: 200, seq: 4, rev: 1, replay: 1 }, 'gone'],
    ['refused for good', { status: 422, code: 'rejected', reason: 'seat_cap' }, 'seat_cap'],
    [
      'refused for a name',
      { status: 422, code: 'name_invalid', reason: 'invalid' },
      'name_invalid',
    ],
    ['forbidden', { status: 403, code: 'forbidden' }, 'forbidden'],
    ['in conflict', { status: 409, code: 'conflict', head: null, since: [] }, 'conflict'],
    ['busy', { status: 409, code: 'busy' }, null],
    ['over the limit of the day', { status: 429, code: 'daily_cap', retry_after: 60 }, null],
    [
      'over the limit of the group',
      { status: 429, code: 'group_daily_cap', retry_after: 60 },
      null,
    ],
  ];
  it.each(rows)('%s', async (_name, result, expected) => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    resulting(phone, (id) => ({ id, ...result }) as OpResult);
    expect((await phone.client.sync()).status).toBe(expected === null ? 'waiting' : 'done');
    expect(await left(phone)).toEqual(expected === 'gone' ? [] : [[1, expected]]);
  });

  it('keeps what is wrong with it', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addComment(1, uuid('thing', 7), ''), addBill(2, [seat(1), seat(9)]));
    await phone.client.sync();
    const [first, second] = await phone.memory.outbox();
    expect(first).toMatchObject({ reason: 'invalid', tries: 1 });
    expect(first?.issues?.length).toBeGreaterThan(0);
    expect(second).toMatchObject({ reason: 'seat_unknown', tries: 1 });
  });

  it('says no longer what was wrong once that is over', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    const issues = [{ path: 's.d', code: 'too_long' as const }];
    await phone.memory.commit({
      outboxPut: [queued(addBill(1), 1, { reason: 'unknown', issues })],
    });
    server.leave(G, `a:${ANA.account}`, 'unknown');
    await phone.client.sync();
    server.enter(G, `a:${ANA.account}`, seat(1));
    phone.before = (r) => (hasOps(r) ? { kind: 'offline' } : null);
    await phone.client.sync();
    const [item] = await phone.memory.outbox();
    expect(item?.reason).toBeNull();
    expect(item).not.toHaveProperty('issues');
  });

  it('shows a bill that landed on a later page, and one that landed while pages wait', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    server.limits.rows = 2;
    for (let n = 1; n <= 6; n += 1) server.addName(G, seat(10 + n), 'Chandra');
    await type(phone, addBill(1), addSeat(2, seat(3)));
    // One to count the items as sent, and one for the answer.
    phone.commitsLeft = 2;
    await expect(phone.client.sync()).rejects.toThrow(Killed);
    expect(await left(phone)).toEqual([]);
    expect(await phone.memory.entity(G, uuid('thing', 1))).toMatchObject({
      rev: 1,
      deleted: false,
    });
    expect((await phone.memory.seats(G)).map(({ id }) => id)).toContain(seat(3));
    phone.start();
    await phone.client.sync();
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('pauses sending until the limit of the day is over, and still pulls', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    resulting(phone, (id) => ({ id, status: 429, code: 'daily_cap', retry_after: 60 }));
    await phone.client.sync();
    phone.requests.length = 0;
    server.addName(G, seat(7), 'Chandra');
    phone.clock.advance(59_000);
    await phone.client.sync();
    expect(phone.syncs.map(({ ops }) => ops)).toEqual([[]]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    phone.before = () => null;
    phone.clock.advance(1_000);
    await phone.client.sync();
    expect(await left(phone)).toEqual([]);
  });

  it('pauses all groups at the limit of the day, whichever of them met it', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    await phone.client.sync();
    await type(phone, addBill(1));
    resulting(phone, (id) => ({ id, status: 429, code: 'daily_cap', retry_after: 7_200 }));
    await phone.client.sync();
    phone.before = () => null;
    await type(phone, addBill(2, undefined, { g: G2 }));
    await phone.client.sync();
    expect(await left(phone)).toHaveLength(2);
  });

  it('pauses one group at its own limit, and sends to the others', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2, undefined, { g: G2 }));
    phone.after = (r, reply) =>
      edited(reply, (body) => {
        const { ops } = r.body as SyncRequest;
        if (ops.some(({ g }) => g === G)) {
          body.results = body.results.map((result) =>
            result.id === uuid('op', 1)
              ? { id: result.id, status: 429, code: 'group_daily_cap', retry_after: 60 }
              : result,
          );
          body.ops = body.ops.filter(({ group_id }) => group_id !== G);
          for (const row of body.groups) if (row.g === G) row.head_seq = 3;
          for (const row of body.groups) if (row.g === G) row.balances = {};
        }
      });
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, null]]);
    await type(phone, addBill(3, undefined, { g: G2 }));
    phone.requests.length = 0;
    phone.after = (_r, reply) => reply;
    await phone.client.sync();
    expect(phone.syncs[0]?.ops.map(({ id }) => id)).toEqual([uuid('op', 3)]);
  });

  it('keeps a bill waiting while what it needs is refused for the day', async () => {
    const server = new LedgerServer();
    const phone = new Phone(server, ANA);
    await phone.client.sync();
    await type(phone, createGroup(1), addBill(2, [seat(1)]));
    resulting(phone, (id) =>
      id === uuid('op', 1)
        ? { id, status: 429, code: 'daily_cap', retry_after: 60 }
        : { id, status: 404, code: 'not_found' },
    );
    await phone.client.sync();
    expect(await left(phone)).toEqual([
      [1, null],
      [2, null],
    ]);
  });

  it('keeps a comment waiting while the bill it is on has to wait', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addComment(2, uuid('thing', 1)));
    resulting(phone, (id) =>
      id === uuid('op', 1)
        ? { id, status: 429, code: 'daily_cap', retry_after: 60 }
        : { id, status: 422, code: 'rejected', reason: 'target_missing' },
    );
    await phone.client.sync();
    expect(await left(phone)).toEqual([
      [1, null],
      [2, null],
    ]);
  });

  it('says not found when nothing is on its way that would help', async () => {
    const { phone } = world();
    await phone.client.sync();
    await phone.memory.commit({
      outboxPut: [queued(addBill(1, undefined, { g: G2 }), 1)],
    });
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, 'not_found']]);
  });

  it('knows its own bill in a conflict, and does not call it one', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    const own = server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)]));
    const row: OpRecord = { ...own, op_id: uuid('op', 1) };
    resulting(phone, (id) => ({ id, status: 409, code: 'conflict', head: own, since: [row] }));
    await phone.client.sync();
    expect(await left(phone)).toEqual([]);
  });

  it('calls nothing a conflict that the server did not list whole', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    resulting(phone, (id) => ({
      id,
      status: 409,
      code: 'conflict',
      head: null,
      since: [],
      more: 1,
    }));
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(await left(phone)).toEqual([[1, null]]);
  });

  it('lets a refused item go once its op turns up after all', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await phone.memory.commit({ outboxPut: [queued(addBill(1), 1, { reason: 'conflict' })] });
    server.write(G, {
      id: uuid('op', 1),
      kind: 'expense.put',
      entityKind: 'expense',
      entityId: uuid('thing', 1),
      state: bill(uuid('thing', 1), [seat(1), seat(2)]),
    });
    await phone.client.sync();
    expect(await left(phone)).toEqual([]);
  });

  it('does not take the op of another bill for its own', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await phone.memory.commit({ outboxPut: [queued(addBill(1), 1, { reason: 'id_taken' })] });
    server.write(G, {
      id: uuid('op', 1),
      kind: 'expense.put',
      entityKind: 'expense',
      entityId: uuid('thing', 5),
      state: bill(uuid('thing', 5), [seat(1), seat(2)]),
    });
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, 'id_taken']]);
  });
});

describe('what goes with the ops', () => {
  it('is no cursor of a group whose own create still waits', async () => {
    const { phone } = world();
    await phone.client.sync();
    await phone.memory.commit({ outboxPut: [queued(createGroup(1), 1)] });
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs[0]?.cursors).toEqual({});
  });

  it('is all of a new group, also when the first page has no room for it', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    server.limits.rows = 2;
    server.addName(G, seat(7), 'Chandra');
    await type(phone, createGroup(1, G2), addSeat(2, seat(3), { g: G2 }));
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.reads).toEqual([]);
    for (const g of [G, G2]) expect(await copyOf(phone, g)).toEqual(truthOf(server, g));
  });

  it('is there after the round also when it went out with a question about another group', async () => {
    const { server } = world();
    addShared(server, G2);
    for (const g of [G, G2]) server.enter(g, `d:${GUEST.tag}`, seat(1));
    // What a guest typed goes out once an answer said who is there.
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    // A group that is to be loaded again is not asked for, so the phone has to ask what became of it.
    const group = (await phone.memory.group(G2)) as LocalGroup;
    await phone.memory.commit({ groups: [{ ...group, loading: '' }] });
    server.leave(G2, `d:${GUEST.tag}`, 'claimed');
    await type(phone, addBill(1));
    phone.requests.length = 0;
    expect(await phone.client.sync()).toMatchObject({ status: 'done', gone: [{ g: G2 }] });
    expect(phone.syncs.map(({ ops, cursors }) => [ops.length, Object.keys(cursors)])).toEqual([
      [0, [G]],
      [1, [G2]],
      [0, [G]],
    ]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('keeps a bill that came before its new person waiting, not refused', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addSeat(1, seat(3)), addBill(2, [seat(1), seat(3)]));
    let busy = true;
    phone.before = (r) => {
      if (!hasOps(r) || !busy) return null;
      busy = false;
      const { ops, ...rest } = r.body as SyncRequest;
      return edited(server.handle(phone.session, { ...r, body: { ...rest, ops: [] } }), (body) => {
        body.results = ops.map(({ id }): OpResult =>
          id === uuid('op', 1)
            ? { id, status: 409, code: 'busy' }
            : { id, status: 422, code: 'rejected', reason: 'seat_unknown', seat: seat(3) },
        );
      });
    };
    await phone.client.sync();
    expect(await left(phone)).toEqual([]);
    expect(server.head(G, uuid('thing', 2))).toBeDefined();
  });
});

describe('a request that is too much', () => {
  it('is split when it is too heavy', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await phone.memory.commit({
      outboxPut: [1, 2, 3, 4].map((n) => queued(addBill(n), n, { weight: 1 })),
    });
    server.limits.weight = 2;
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs.map(({ ops }) => ops.length)).toEqual([4, 2, 2]);
    expect(await left(phone)).toEqual([]);
  });

  it('is halved when it brings too many names, as the answer does not say what to send', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => addBill(n)));
    server.limits.seats = 3 * syncNames(addBill(1));
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs.map(({ ops }) => ops.length)).toEqual([8, 3, 3, 2]);
    expect(await left(phone)).toEqual([]);
  });

  it('ends with one item that is too heavy by itself marked, and the others sent', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2));
    phone.before = (r) =>
      hasOps(r) && (r.body as SyncRequest).ops.some(({ id }) => id === uuid('op', 1))
        ? problem(413, 'too_heavy', { details: { weight: 9, allowed: 5 } })
        : null;
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, 'invalid']]);
    expect(server.head(G, uuid('thing', 2))).toBeDefined();
  });

  it('is split when it is too large', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2), addBill(3), addBill(4));
    phone.requests.length = 0;
    phone.before = (r) =>
      (r.body as SyncRequest).ops.length > 1 ? problem(413, 'too_large') : null;
    await phone.client.sync();
    expect(await left(phone)).toEqual([]);
    expect(phone.requests.length).toBeLessThan(12);
  });

  it('marks the item that makes a request invalid, and sends the others', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2), addBill(3));
    phone.before = (r) => {
      const at = (r.body as SyncRequest).ops.findIndex(({ id }) => id === uuid('op', 2));
      const issues = [{ path: `ops.${at}.id`, code: 'id' }];
      return at < 0 ? null : problem(400, 'invalid', { details: { issues } });
    };
    expect((await phone.client.sync()).status).toBe('done');
    expect(await left(phone)).toEqual([[2, 'invalid']]);
  });
});

describe('an answer that fails or never comes', () => {
  it.each([
    ['offline', { kind: 'offline' } as const],
    ['a page of 500', { kind: 'blocked', status: 500 } as const],
    ['our own 500', problem(500, 'internal')],
  ])('%s halves what is sent the second time, and success brings it back', async (_name, reply) => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, ...Array.from({ length: 8 }, (_, i) => addBill(i + 1)));
    phone.requests.length = 0;
    const sizes: number[] = [];
    phone.before = (r) => {
      if (!hasOps(r)) return null;
      const { length } = (r.body as SyncRequest).ops;
      sizes.push(length);
      return length > 2 && sizes.length < 4 ? reply : null;
    };
    // The second failure of a round ends the sending, and the next round goes on with less.
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(sizes).toEqual([8, 8]);
    phone.clock.advance(8_000);
    expect((await phone.client.sync()).status).toBe('done');
    expect(sizes).toEqual([8, 8, 4, 2, 4, 2]);
    expect(await left(phone)).toEqual([]);
  });

  it('sets the one item aside that fails alone, and sends the others', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2), addBill(3), addComment(4, uuid('thing', 2)));
    phone.before = (r) =>
      hasOps(r) && (r.body as SyncRequest).ops.some(({ id }) => id === uuid('op', 2))
        ? problem(500, 'internal')
        : null;
    for (let n = 0; n < 4; n += 1) {
      expect((await phone.client.sync()).status).toBe('waiting');
      phone.clock.advance(15_000);
    }
    expect(await left(phone)).toEqual([
      [2, null],
      [4, null],
    ]);
    expect(server.head(G, uuid('thing', 3))).toBeDefined();
    phone.before = () => null;
    phone.clock.advance(3_600_000);
    await phone.client.sync();
    expect(await left(phone)).toEqual([]);
  });

  it('never sends twice what landed while its answer was lost', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2));
    let lost = 0;
    phone.after = (r, reply) => {
      if (!hasOps(r) || lost > 0) return reply;
      lost += 1;
      return { kind: 'offline' };
    };
    await phone.client.sync();
    expect(phone.syncs.filter(({ ops }) => ops.length > 0)).toHaveLength(1);
    expect(await left(phone)).toEqual([]);
    expect(server.need(G).ops).toHaveLength(5);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('does not count a lost answer against the ops that landed', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2));
    let trouble = 2;
    const sizes: number[] = [];
    phone.before = (r) => {
      if (hasOps(r)) sizes.push((r.body as SyncRequest).ops.length);
      return hasOps(r) && trouble === 1 && trouble-- > 0 ? { kind: 'offline' } : null;
    };
    phone.after = (r, reply) =>
      hasOps(r) && trouble === 2 && trouble-- > 0 ? { kind: 'offline' } : reply;
    await phone.client.sync();
    await type(phone, addBill(3), addBill(4));
    await phone.client.sync();
    expect(sizes).toEqual([2, 2, 2]);
    expect(await left(phone)).toEqual([]);
  });

  it('does not count a failure of everything against the ops', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2));
    phone.before = answers({ kind: 'offline' });
    for (let n = 0; n < 4; n += 1) expect((await phone.client.sync()).status).toBe('offline');
    phone.requests.length = 0;
    phone.before = () => null;
    await phone.client.sync();
    expect(phone.syncs[0]?.ops).toHaveLength(2);
  });

  it('goes on with the other groups when one of them cannot be pulled', async () => {
    const server = new LedgerServer();
    const ids = [1, 2, 3, 4, 5].map((n) => uuid('group', n));
    for (const g of ids) addShared(server, g);
    const phone = new Phone(server, ANA);
    await phone.client.sync();
    for (const g of ids) server.addName(g, seat(7), 'Chandra');
    const bad = ids[2] as string;
    phone.before = (r) =>
      r.path === '/api/sync' && bad in (r.body as SyncRequest).cursors
        ? problem(500, 'internal')
        : null;
    expect((await phone.client.sync()).status).toBe('waiting');
    expect((await phone.memory.meta()).backoff).toBe(1);
    // It still waits for that group, and for nothing else.
    expect((await phone.client.sync()).status).toBe('waiting');
    expect((await phone.memory.meta()).backoff).toBe(0);
    for (const g of ids) if (g !== bad) expect(await copyOf(phone, g)).toEqual(truthOf(server, g));
    expect((await phone.memory.group(bad))?.cursor).toBe(3);
    // It is left alone for a while, and then asked for by itself.
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs.map(({ cursors }) => Object.keys(cursors).length)).toEqual([4]);
    phone.clock.advance(3_600_000);
    phone.before = () => null;
    await phone.client.sync();
    expect(await copyOf(phone, bad)).toEqual(truthOf(server, bad));
  });

  it('does not blame a group when nothing works at all', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.before = answers(problem(500, 'internal'));
    for (let n = 0; n < 3; n += 1) expect((await phone.client.sync()).status).toBe('waiting');
    phone.before = () => null;
    phone.requests.length = 0;
    await phone.client.sync();
    expect(phone.syncs[0]?.cursors).toEqual({ [G]: 3 });
  });

  it('takes an answer of another shape for a failure', async () => {
    const { phone } = world();
    phone.before = answers({ kind: 'ok', body: { hello: 1 } });
    const before = JSON.parse(phone.memory.dump()) as { groups: unknown; outbox: unknown };
    expect((await phone.client.sync()).status).toBe('waiting');
    const after = JSON.parse(phone.memory.dump()) as { groups: unknown; outbox: unknown };
    expect([after.groups, after.outbox]).toEqual([before.groups, before.outbox]);
  });
});

describe('when the server is busy', () => {
  it('waits a little and tries again, one group at a time after the second', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2, undefined, { g: G2 }), addBill(3));
    phone.requests.length = 0;
    let busy = 2;
    phone.before = (r) => {
      if (busy === 0 || !hasOps(r)) return null;
      busy -= 1;
      const { ops, ...rest } = r.body as SyncRequest;
      return edited(server.handle(phone.session, { ...r, body: { ...rest, ops: [] } }), (body) => {
        body.results = ops.map(({ id }) => ({ id, status: 409, code: 'busy' }));
      });
    };
    expect((await phone.client.sync()).status).toBe('done');
    expect(phone.syncs.map(({ ops }) => ops.map(({ id }) => id.slice(-1)).join(''))).toEqual([
      '123',
      '123',
      '13',
      '2',
    ]);
    expect(phone.pauses).toHaveLength(2);
    for (const ms of phone.pauses) {
      expect(ms).toBeGreaterThanOrEqual(200);
      expect(ms).toBeLessThanOrEqual(1_500);
    }
    expect(await left(phone)).toEqual([]);
  });

  it('leaves a group alone after five tries, and sends to the others', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2, undefined, { g: G2 }));
    phone.requests.length = 0;
    phone.before = (r) => {
      if (!hasOps(r)) return null;
      const { ops, ...rest } = r.body as SyncRequest;
      if (!ops.some(({ g }) => g === G)) return null;
      return edited(server.handle(phone.session, { ...r, body: { ...rest, ops: [] } }), (body) => {
        body.results = ops.map(({ id }) => ({ id, status: 409, code: 'busy' }));
      });
    };
    expect((await phone.client.sync()).status).toBe('waiting');
    const tried = phone.syncs.filter(({ ops }) => ops.some(({ g }) => g === G));
    expect(tried).toHaveLength(5);
    expect(await left(phone)).toEqual([[1, null]]);
  });
});

describe('a newer server', () => {
  const bad: [string, (body: SyncReply) => void][] = [
    ['an op of a newer schema', ({ ops }) => Object.assign(ops[0] as OpRecord, { schema_v: 2 })],
    [
      'an op of an unknown kind',
      ({ ops }) => Object.assign(ops[0] as OpRecord, { kind: 'poll.add' }),
    ],
    ['an op with an unknown key', ({ ops }) => Object.assign(ops[0] as OpRecord, { mood: 1 })],
    ['a higher least version', ({ config }) => Object.assign(config, { min_version: '1.0.1' })],
  ];
  it.each(bad)('%s stores the settings only, and asks for an update', async (_name, change) => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    const before = JSON.parse(phone.memory.dump()) as { meta: object; outbox: object };
    server.addName(G, seat(7), 'Chandra');
    server.config = {
      ...server.config,
      notices: [{ id: 'n1', code: 'news', since: 1, text: 'Hi' }],
    };
    phone.after = (_r, reply) => edited(reply, change);
    expect((await phone.client.sync()).status).toBe('refresh');
    const after = JSON.parse(phone.memory.dump()) as {
      meta: { config: object; nextAt: number };
      outbox: object;
    };
    expect(after.meta.config).toMatchObject({ notices: [{ id: 'n1' }] });
    const { config, nextAt } = after.meta;
    const refresh = { version: '1.0.0', at: phone.clock.now() };
    // The bill is still there, and counted as sent.
    expect((await phone.memory.outbox()).map(({ tries }) => tries)).toEqual([1]);
    const { outbox } = after;
    expect(after).toEqual({ ...before, outbox, meta: { ...before.meta, config, nextAt, refresh } });
    // The updated app reads it all, and nothing typed was lost or sent twice.
    phone.after = (_r, reply) => reply;
    phone.version = '1.0.1';
    phone.start();
    expect((await phone.client.sync()).status).toBe('done');
    expect((await phone.memory.meta()).refresh).toBeNull();
    expect(await left(phone)).toEqual([]);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    expect(server.need(G).ops).toHaveLength(5);
  });

  it.each([
    ['1.0.0', '1.0.0', 'done'],
    ['1.10.0', '1.9.9', 'done'],
    ['1.9.9', '1.10.0', 'refresh'],
    ['2.0.0', '1.99.99', 'done'],
  ])('version %s where %s is the least: %s', async (version, least, status) => {
    const { server, phone } = world();
    server.config = { ...server.config, min_version: least };
    phone.version = version;
    phone.start();
    expect((await phone.client.sync()).status).toBe(status);
  });
});

describe('a group that left', () => {
  it.each([[true], [false]])(
    'is in the outcome with its reason, unsent items: %s',
    async (unsent) => {
      const { server, phone } = world();
      await phone.client.sync();
      if (unsent) await type(phone, addBill(1));
      server.leave(G, `a:${ANA.account}`, 'removed');
      expect((await phone.client.sync()).gone).toEqual([{ g: G, why: 'removed' }]);
      expect(await phone.memory.group(G)).toBeNull();
      expect(await phone.memory.seats(G)).toEqual([]);
      expect(await left(phone)).toEqual(unsent ? [[1, 'removed']] : []);
    },
  );

  it('stays when the same answer lists it', async () => {
    const { phone } = world();
    await phone.client.sync();
    phone.after = (_r, reply) =>
      edited(reply, (body) => void body.gone.push({ g: G, why: 'removed' }));
    expect(await phone.client.sync()).toMatchObject({ status: 'done', gone: [] });
    expect(await phone.memory.group(G)).not.toBeNull();
  });

  it('takes its limits with it, and starts without them when it is back', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    resulting(phone, (id) => ({ id, status: 429, code: 'group_daily_cap', retry_after: 7_200 }));
    await phone.client.sync();
    phone.before = () => null;
    server.leave(G, `a:${ANA.account}`, 'link_reset');
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, 'link_reset']]);
    server.enter(G, `a:${ANA.account}`, seat(1));
    await phone.client.sync();
    expect(await left(phone)).toEqual([]);
  });

  it('is listed once when two answers name it', async () => {
    const { server, phone } = world();
    addShared(server, G2);
    await phone.client.sync();
    server.leave(G, `a:${ANA.account}`, 'signed_out');
    for (let n = 1; n < 5; n += 1) server.addName(G2, seat(10 + n), 'Chandra');
    server.limits.rows = 2;
    phone.after = (_r, reply) =>
      edited(reply, (body) => {
        body.gone = [{ g: G, why: 'signed_out' }];
      });
    expect((await phone.client.sync()).gone).toEqual([{ g: G, why: 'signed_out' }]);
  });

  // Every way a group leaves is here, so that a new one needs a decision.
  const ways: Record<GoneReason, true> = {
    ...{ purged: true, signed_out: true, link_reset: true, claimed: true, removed: true },
    unknown: true,
  };
  const people = { 'an account': ANA, 'a guest': GUEST };
  const all = Object.entries(people).flatMap(([who, me]) =>
    (Object.keys(ways) as GoneReason[]).map((why) => [who, why, me] as const),
  );

  /** A phone with a bill of whoever is here as seat 1, and the way they are known in the group. */
  async function typed(me: Session) {
    const { server, phone } = world();
    const holder = me.account === null ? `d:${me.tag}` : `a:${me.account}`;
    server.enter(G, holder, seat(1));
    phone.session = me;
    await phone.client.sync();
    await type(phone, addBill(1));
    return { server, phone, holder };
  }

  it.each(all)('sends what %s typed when they are back after %s', async (_who, why, me) => {
    const { server, phone, holder } = await typed(me);
    server.leave(G, holder, why);
    await phone.client.sync();
    // It waits with the reason for as long as they are out.
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, why]]);
    server.enter(G, holder, seat(1));
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(await left(phone)).toEqual([]);
    expect(server.landed.get(uuid('op', 1))).toMatchObject({ ...me, seat: seat(1) });
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  // An account has its changes under any name; a guest is no more than the name.
  it.each(all)('knows what %s typed under another name after %s', async (_who, why, me) => {
    const { server, phone, holder } = await typed(me);
    server.addName(G, seat(3), 'Chandra');
    server.leave(G, holder, why);
    await phone.client.sync();
    server.enter(G, holder, seat(3));
    const isTheirs = me.account !== null;
    expect(await phone.client.sync()).toMatchObject({ discarded: isTheirs ? 0 : 1 });
    expect(await left(phone)).toEqual([]);
    expect([...server.landed.values()]).toMatchObject(isTheirs ? [{ ...me, seat: seat(3) }] : []);
  });

  // The answer says of the bill that there is no such group, and does not say why the group is gone.
  it.each(Object.entries(people))(
    'sends what was not found once %s is back in the group',
    async (_who, me) => {
      const { server, phone, holder } = await typed(me);
      server.leave(G, holder, 'unknown');
      server.odd.isSilent = () => true;
      await phone.client.sync();
      expect(await left(phone)).toEqual([[1, 'not_found']]);
      server.odd.isSilent = () => false;
      await phone.client.sync();
      server.enter(G, holder, seat(1));
      await phone.client.sync();
      expect(await left(phone)).toEqual([]);
      expect(server.landed.size).toBe(1);
    },
  );

  it.each(Object.entries(people))(
    'asks once more about the bill of %s in a deleted group they come back to',
    async (_who, me) => {
      const { server, phone, holder } = await typed(me);
      const asked = () => phone.syncs.filter(({ ops }) => ops.length > 0).length;
      const gone = { id: uuid('op', 91), entityKind: 'group', entityId: G } as const;
      const state = server.head(G, G)?.state ?? {};
      server.write(G, { ...gone, kind: 'group.delete', state: { ...state, del: 1 } });
      await phone.client.sync();
      expect([await left(phone), asked()]).toEqual([[[1, 'group_deleted']], 1]);

      // Still deleted when they are back: it is refused again, and then it waits.
      server.leave(G, holder, 'link_reset');
      await phone.client.sync();
      expect(await left(phone)).toEqual([[1, 'group_deleted']]);
      server.enter(G, holder, seat(1));
      for (let n = 0; n < 4; n += 1) await phone.client.sync();
      expect([await left(phone), asked()]).toEqual([[[1, 'group_deleted']], 2]);

      server.leave(G, holder, 'link_reset');
      await phone.client.sync();
      server.write(G, { ...gone, id: uuid('op', 92), kind: 'group.restore', state });
      server.enter(G, holder, seat(1));
      await phone.client.sync();
      expect([await left(phone), asked()]).toEqual([[], 3]);
    },
  );

  // The answer comes while they are let in again: it says neither that they are in the group nor why not.
  it.each(Object.entries(people))(
    'sends what was not found when %s was let in again before the group left the phone',
    async (_who, me) => {
      const { server, phone, holder } = await typed(me);
      server.leave(G, holder, 'unknown');
      server.odd.isSilent = () => true;
      const heard: unknown[] = [];
      phone.after = (r, reply) => {
        if (!hasOps(r)) return reply;
        phone.after = (_r2, later) => later;
        if (reply.kind === 'ok') heard.push((reply.body as SyncReply).results);
        server.enter(G, holder, seat(1));
        server.odd.isSilent = () => false;
        return reply;
      };
      await phone.client.sync();
      await phone.client.sync();
      expect(heard).toMatchObject([[{ status: 404 }]]);
      expect(await left(phone)).toEqual([]);
      expect(server.landed.size).toBe(1);
    },
  );

  it('keeps an old refusal of an item', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await phone.memory.commit({ outboxPut: [queued(addBill(1), 1, { reason: 'seat_cap' })] });
    server.leave(G, `a:${ANA.account}`, 'signed_out');
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, 'seat_cap']]);
    server.enter(G, `a:${ANA.account}`, seat(1));
    await phone.client.sync();
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, 'seat_cap']]);
    expect(server.landed.size).toBe(0);
  });
});

describe('a change that needs the server at once', () => {
  const edit = (n: number, b: number, ep = 1) => ({ ...addBill(n), id: uuid('op', 50 + n), b, ep });

  it('is answered, and the copy has it', async () => {
    const { server, phone } = world();
    server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)], 500));
    await phone.client.sync();
    phone.requests.length = 0;
    const answer = await phone.client.sendNow(edit(1, 1));
    expect(answer).toMatchObject({ result: { status: 200, rev: 2 } });
    expect(phone.syncs).toHaveLength(1);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('pulls first when the phone does not know yet who it is', async () => {
    const { phone } = world();
    expect(await phone.client.sendNow(addBill(1))).toMatchObject({ result: { status: 200 } });
    expect(phone.syncs[0]?.ops).toEqual([]);
  });

  it('brings back a true conflict, and changes no money by itself', async () => {
    const { server, phone } = world();
    server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)], 500));
    await phone.client.sync();
    server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)], 700));
    const answer = await phone.client.sendNow(edit(1, 1));
    expect(answer).toMatchObject({ result: { status: 409, code: 'conflict', head: { rev: 2 } } });
    expect(server.head(G, uuid('thing', 1))?.state).toMatchObject({ tot: 700 });
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('loads the group again before it answers, after a restore', async () => {
    const { server, phone } = world();
    server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)], 500));
    const copy = server.copy();
    server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)], 700));
    await phone.client.sync();
    server.restore(copy);
    const answer = await phone.client.sendNow(edit(1, 2));
    expect(answer).toMatchObject({ result: { status: 409, code: 'conflict', since: [] } });
    expect(await phone.memory.group(G)).toMatchObject({ epoch: 2, loading: null });
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });

  it('finds its own op when the conflict could not list them all', async () => {
    const { server, phone } = world();
    server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)], 500));
    await phone.client.sync();
    phone.after = () => ({ kind: 'offline' });
    expect(await phone.client.sendNow(edit(1, 1))).toEqual({ offline: true });
    server.putBill(G, uuid('thing', 1), bill(uuid('thing', 1), [seat(1), seat(2)], 700));
    phone.after = (_r, reply) =>
      edited(reply, ({ results }) => {
        for (const result of results)
          if (result.status === 409 && result.code === 'conflict')
            Object.assign(result, { since: result.since.slice(1), more: 1 });
      });
    expect(await phone.client.sendNow(edit(1, 1))).toEqual({
      result: { id: uuid('op', 51), status: 200, seq: 5, rev: 2, replay: 1 },
    });
  });

  describe('under an id that the server calls taken', () => {
    const [thing, mine] = [uuid('thing', 1), uuid('op', 51)];
    const TAKEN = { id: mine, status: 422, code: 'rejected', reason: 'id_taken' } as const;
    const costs = (tot: number) => bill(thing, [seat(1), seat(2)], tot);
    /** A phone with a bill of 500 in its copy. */
    async function started() {
      const all = world();
      all.server.putBill(G, thing, costs(500));
      await all.phone.client.sync();
      return all;
    }
    type Phone = Awaited<ReturnType<typeof started>>['phone'];
    /** Sends the edit so that it lands and its answer is lost. */
    async function loses(phone: Phone): Promise<void> {
      phone.after = () => ({ kind: 'offline' });
      expect(await phone.client.sendNow(edit(1, 1))).toEqual({ offline: true });
    }
    /** Has the server say of every change from here on that its id is taken. */
    const refuses = (phone: Phone): void => {
      phone.after = (r, reply) =>
        r.path === '/api/sync'
          ? edited(reply, (body) => {
              body.results = body.results.map(() => TAKEN);
            })
          : reply;
    };

    it('landed when somebody used the id once more since', async () => {
      const { server, phone } = await started();
      await loses(phone);
      server.putBill(G, thing, costs(700));
      const of = { kind: 'expense.put', entityKind: 'expense', entityId: thing } as const;
      server.write(G, { ...of, id: mine, state: costs(900) });
      refuses(phone);
      expect(await phone.client.sendNow(edit(1, 1))).toEqual({
        result: { id: mine, status: 200, seq: 5, rev: 2, replay: 1 },
      });
    });

    it('did not land when only an earlier try with other content did', async () => {
      const { server, phone } = await started();
      await loses(phone);
      refuses(phone);
      const second = { ...edit(1, 1), s: costs(900) };
      expect(await phone.client.sendNow(second)).toEqual({ result: TAKEN });
      expect(server.head(G, thing)).toMatchObject({ op_id: mine, rev: 2 });
      expect(server.head(G, thing)?.state).not.toMatchObject({ tot: 900 });
      expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    });

    it('did not land when the copy has the id for another thing, or not at all', async () => {
      const { server, phone } = await started();
      server.putBill(G, thing, costs(700));
      refuses(phone);
      expect(await phone.client.sendNow(edit(1, 1))).toEqual({ result: TAKEN });
      const other = uuid('thing', 2);
      const of = { kind: 'expense.put', entityKind: 'expense', entityId: other } as const;
      for (const tot of [100, 200])
        server.write(G, { ...of, id: mine, state: bill(other, [seat(1), seat(2)], tot) });
      expect(await phone.client.sendNow(edit(1, 1))).toEqual({ result: TAKEN });
      expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    });

    it('did not land when a restore took it away', async () => {
      const { server, phone } = await started();
      const before = server.copy();
      expect(await phone.client.sendNow(edit(1, 1))).toMatchObject({ result: { status: 200 } });
      server.restore(before);
      refuses(phone);
      expect(await phone.client.sendNow(edit(1, 1))).toEqual({ result: TAKEN });
      expect(await phone.memory.group(G)).toMatchObject({ epoch: 2 });
    });
  });

  it.each([
    [{ kind: 'offline' } as const, { offline: true }],
    [problem(503, 'maintenance'), { problem: 'maintenance' }],
    [problem(500, 'internal'), { problem: 'internal' }],
    [{ kind: 'blocked', status: 503 } as const, { problem: 'blocked' }],
  ])('says so when it cannot be sent', async (reply, expected) => {
    const { phone } = world();
    await phone.client.sync();
    phone.before = answers(reply);
    expect(await phone.client.sendNow(addBill(1))).toEqual(expected);
    expect(await phone.memory.outbox()).toEqual([]);
  });

  it('tries five times when the server is busy', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    phone.requests.length = 0;
    phone.before = (r) => {
      const { ops, ...rest } = r.body as SyncRequest;
      return edited(server.handle(phone.session, { ...r, body: { ...rest, ops: [] } }), (body) => {
        body.results = ops.map(({ id }) => ({ id, status: 409, code: 'busy' }));
      });
    };
    expect(await phone.client.sendNow(addBill(1))).toMatchObject({ result: { code: 'busy' } });
    expect(phone.syncs).toHaveLength(5);
  });

  it('waits for a round under way, and leaves the queue to the next', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.requests.length = 0;
    const [round, answer] = await Promise.all([
      phone.client.sync(),
      phone.client.sendNow(addBill(2)),
    ]);
    expect(round.status).toBe('done');
    expect(answer).toMatchObject({ result: { status: 200 } });
    await type(phone, addBill(3));
    await phone.client.sendNow(addBill(4));
    expect(await left(phone)).toEqual([[1, null]]);
  });
});

describe('what the phone reports about its page', () => {
  it('is cut to what the server takes, and sent once an answer comes', async () => {
    const seen: number[] = [];
    const { phone } = world({
      diag: () => {
        seen.push(1);
        return seen.length === 1
          ? { csp: 5_000, dirs: { 'img-src': 4_000, 'script-src': 2 } }
          : null;
      },
    });
    phone.script.push(answers({ kind: 'offline' }));
    await phone.client.sync();
    await phone.client.sync();
    const capped = { csp: 1_000, dirs: { 'img-src': 1_000, 'script-src': 2 }, sums: 0 };
    expect(phone.syncs.slice(0, 2).map(({ diag }) => diag)).toEqual([capped, capped]);
    expect(phone.syncs.slice(2).every(({ diag }) => diag === null)).toBe(true);
  });
});

describe('a guest', () => {
  it('sees that it cannot start a group', async () => {
    const { server } = world();
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    await type(phone, createGroup(1, G2));
    await phone.client.sync();
    expect(await left(phone)).toEqual([[1, 'forbidden']]);
    expect(phone.clock.now()).toBe(TEST_EPOCH);
  });
});
