import type { PhoneOp, SyncRequest } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../../../src/lib/sync/memory-store';
import { dropQueued, reviewList, takeDiscarded } from '../../../src/lib/sync/outbox';
import type { Reply } from '../../../src/lib/sync/ports';
import type { OutboxItem } from '../../../src/lib/sync/types';
import { viewGroup, viewGroups } from '../../../src/lib/sync/view';
import { addBill, addSeat, bill, createGroup, G, G2, queued, seat, uuid } from './helpers/make';
import {
  addShared,
  ANA,
  answers,
  BRUNO,
  copyOf,
  edited,
  GUEST,
  hasOps,
  Phone,
  truthOf,
  type,
  world,
} from './helpers/phone';
import { LedgerServer, problem, type Session } from './helpers/server';

/** What a store that was emptied holds: that it was, how many changes went with it, and nothing else. */
const emptied = async (discarded = 0): Promise<string> => {
  const store = new MemoryStore();
  await store.commit({ meta: { wiped: true, discarded } });
  return store.dump();
};

/** Everything a phone keeps but its settings. */
const without = (dump: string): unknown => ({ ...(JSON.parse(dump) as object), meta: null });

describe('another person on the phone', () => {
  it('sees nothing of the last one, and sends nothing for them', async () => {
    const { server, phone } = world();
    server.addGroup(G2, { [seat(1)]: 'Ana' }, { [`a:${ANA.account}`]: seat(1) });
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2, [seat(1)], { g: G2 }));
    phone.session = BRUNO;
    const outcome = await phone.client.sync();
    expect(outcome).toMatchObject({ status: 'done', discarded: 2 });
    expect(await phone.memory.outbox()).toEqual([]);
    expect((await phone.memory.groups()).map(({ id }) => id)).toEqual([G]);
    const dump = phone.memory.dump();
    expect(dump).not.toContain(G2);
    const { events } = JSON.parse(dump) as { events: Record<string, { payload: { l: string } }> };
    expect(Object.values(events).map(({ payload }) => payload.l)).toEqual([BRUNO.account]);
    const meta = await phone.memory.meta();
    expect(meta.identity).toEqual(BRUNO);
    expect(meta.set?.profile.id).toBe(BRUNO.account);
    expect(server.head(G, uuid('thing', 1))).toBeUndefined();
    expect(server.head(G2, uuid('thing', 2))).toBeUndefined();
    // The request after the change of hands asked for everything, as a new phone does.
    const at = phone.syncs.findIndex(({ tag }, i) => i > 0 && tag === null);
    expect(phone.syncs[at]).toMatchObject({
      cursors: {},
      account_seq: null,
      account_rev: null,
      ops: [],
    });
  });

  it('finds what they left themselves, whoever the phone thought was here', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    const by = { tag: BRUNO.tag, account: BRUNO.account, seat: seat(2) };
    await phone.memory.commit({ outboxPut: [queued(addBill(1), 1, { by })] });
    phone.session = BRUNO;
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
  });

  it('with another account under the same tag starts from nothing too', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    phone.session = { tag: ANA.tag, account: BRUNO.account };
    await phone.client.sync();
    expect((await phone.memory.meta()).set?.profile.id).toBe(BRUNO.account);
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    expect((await phone.memory.group(G))?.member.seat).toBe(seat(2));
  });

  it('is noticed before anything else in the answer', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    server.config = { ...server.config, min_version: '9.0.0' };
    phone.session = BRUNO;
    let first = true;
    phone.after = (r, reply) => {
      if (r.path !== '/api/sync') return reply;
      const mine = first;
      first = false;
      return edited(reply, (body) => {
        if (!mine) body.config.min_version = '0.0.0';
      });
    };
    expect((await phone.client.sync()).status).toBe('done');
    expect((await phone.memory.meta()).identity).toEqual(BRUNO);
  });

  it('does not get a change that was made for the last one', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    phone.session = BRUNO;
    const [, answer] = await Promise.all([phone.client.sync(), phone.client.sendNow(addBill(1))]);
    expect(answer).toEqual({ problem: 'identity' });
    expect(server.head(G, uuid('thing', 1))).toBeUndefined();
  });

  it('does not get it as another guest either', async () => {
    const { server } = world();
    const next = { tag: BRUNO.tag, account: null };
    server.enter(G, `d:${GUEST.tag}`, seat(1));
    server.enter(G, `d:${next.tag}`, seat(2));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    phone.session = next;
    const [, answer] = await Promise.all([phone.client.sync(), phone.client.sendNow(addBill(1))]);
    expect(answer).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });

  it('is found out by the change itself, which is not made', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    phone.session = BRUNO;
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'identity' });
    expect(server.head(G, uuid('thing', 1))).toBeUndefined();
  });

  it('does not see what became of a change the last one made at once', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    phone.after = (_r, reply) => edited(reply, (body) => void Object.assign(body.me, BRUNO));
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'identity' });
    expect(server.landed.has(uuid('op', 1))).toBe(true);
  });

  it('who comes back finds what they typed, when nobody was there between', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.session = null;
    expect((await phone.client.sync()).status).toBe('signed_out');
    expect(await phone.memory.outbox()).toHaveLength(1);
    // A new session of the same account has a new tag.
    phone.session = { tag: BRUNO.tag, account: ANA.account };
    phone.signIns += 1;
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    expect(server.head(G, uuid('thing', 1))).toBeDefined();
  });

  it('a guest who signs in keeps all of it', async () => {
    const { server } = world();
    server.enter(G, `d:${GUEST.tag}`, seat(1));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.session = ANA;
    phone.signIns += 1;
    phone.requests.length = 0;
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(server.head(G, uuid('thing', 1))?.op_id).toBe(uuid('op', 1));
    expect((await phone.memory.meta()).set?.profile.id).toBe(ANA.account);
  });
});

describe('a guest whose phone somebody else signs in on', () => {
  const mom = seat(3);

  /** A group with a third name, Mom, and the phone she uses as a guest. */
  async function momsPhone(): Promise<{ server: LedgerServer; phone: Phone }> {
    const { server } = world();
    server.addName(G, mom, 'Mom');
    server.enter(G, `d:${GUEST.tag}`, mom);
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    phone.requests.length = 0;
    return { server, phone };
  }

  /** The ops the phone sent, by what they were sent as. */
  const sentBy = (phone: Phone): [string, string | null][] =>
    phone.syncs.flatMap(({ account, ops }) =>
      ops.map(({ id }): [string, string | null] => [id, account]),
    );

  it.each([true, false])(
    'has her bill given up, and never sent for the other (the server looks: %s)',
    async (checks) => {
      const { server, phone } = await momsPhone();
      server.checksAccount = checks;
      await type(phone, addBill(1));
      phone.session = ANA;
      phone.signIns += 1;
      expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 1 });
      expect(sentBy(phone)).toEqual([]);
      expect(server.landed.size).toBe(0);
      expect(await phone.memory.outbox()).toEqual([]);
      expect((await phone.memory.group(G))?.member.seat).toBe(seat(1));
    },
  );

  it('has it given up when the phone takes another name of the group', async () => {
    const { server, phone } = await momsPhone();
    server.addName(G, seat(4), 'Dad');
    await type(phone, addBill(1));
    server.enter(G, `d:${GUEST.tag}`, seat(4));
    await phone.client.changeWho(() => {
      phone.signIns += 1;
      return Promise.resolve({ group: G, seat: seat(4), me: GUEST });
    });
    expect((await phone.client.sync()).discarded).toBe(1);
    expect(sentBy(phone)).toEqual([]);
    expect(server.landed.size).toBe(0);
  });

  it.each([true, false])(
    'does not have a change that is under way made by the other (the server looks: %s)',
    async (checks) => {
      const { server, phone } = await momsPhone();
      server.checksAccount = checks;
      const at = uuid('thing', 9);
      server.putBill(G, at, bill(at, [seat(1), seat(2)]));
      const edit = { ...addBill(1), e: at, b: 1, ep: 1, s: bill(at, [seat(1), seat(2)], 777) };
      phone.script.push(() => {
        phone.session = ANA;
        phone.signIns += 1;
        return { kind: 'offline' };
      });
      expect(await phone.client.sendNow(edit as PhoneOp)).toEqual({ problem: 'identity' });
      expect(sentBy(phone)).toHaveLength(1);
      expect(server.landed.size).toBe(0);
    },
  );

  it('does not have a change made under a name the phone takes while it looks who is here', async () => {
    const { server, phone } = await momsPhone();
    server.addName(G, seat(4), 'Dad');
    const { meta } = phone.store;
    phone.store.meta = async () => {
      const read = await meta();
      if (phone.signIns === 0) {
        server.enter(G, `d:${GUEST.tag}`, seat(4));
        phone.signIns += 1;
      }
      return read;
    };
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });

  it('is known by the answer when nobody counted the sign-in', async () => {
    const { server, phone } = await momsPhone();
    phone.session = ANA;
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });

  it('has nothing sent when the sign-in comes between the choice of a batch and its sending', async () => {
    const { server, phone } = await momsPhone();
    server.checksAccount = false;
    await type(phone, addBill(1));
    const { groups } = phone.store;
    phone.store.groups = async () => {
      // The first answer named the guest; the bill is chosen and about to go.
      if (phone.requests.length === 1 && phone.signIns === 0) {
        phone.session = ANA;
        phone.signIns += 1;
      }
      return groups();
    };
    expect((await phone.client.sync()).discarded).toBe(1);
    expect(sentBy(phone)).toEqual([]);
    expect(server.landed.size).toBe(0);
  });

  it('keeps a bill when she signs up herself and keeps her name', async () => {
    const { server, phone } = await momsPhone();
    await type(phone, addSeat(1, seat(5)), addBill(2, [mom, seat(5)]));
    const account = uuid('account', 7);
    server.enter(G, `a:${account}`, mom);
    phone.session = { ...GUEST, account };
    phone.signIns += 1;
    expect(await phone.client.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect(sentBy(phone)).toEqual([
      [uuid('op', 1), account],
      [uuid('op', 2), account],
    ]);
    expect(server.landed.get(uuid('op', 2))).toMatchObject({ account, seat: mom });
  });

  it('keeps the group she started, which only she can say is hers, and does not start it', async () => {
    const { server, phone } = await momsPhone();
    await type(phone, createGroup(1, G2));
    phone.session = ANA;
    phone.signIns += 1;
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(sentBy(phone)).toEqual([]);
    expect(server.groups.has(G2)).toBe(false);
    expect(await phone.memory.outbox()).toHaveLength(1);
  });
});

describe('a group that a guest typed and the server refused', () => {
  /** A guest's phone with a new group and a bill in it, after the server refused the group. */
  async function refused(): Promise<{ server: LedgerServer; phone: Phone }> {
    const { server } = world();
    server.addName(G, seat(3), 'Mom');
    server.enter(G, `d:${GUEST.tag}`, seat(3));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    await type(phone, createGroup(1, G2), addBill(2, [seat(1)], { g: G2, d: 'SENTINEL' }));
    await phone.client.sync();
    return { server, phone };
  }

  const both = [uuid('op', 1), uuid('op', 2)];

  it('is hers to see for as long as she is there, with everything in it', async () => {
    const { phone } = await refused();
    const { mine, nobodys } = await reviewList(phone.memory);
    expect(mine.map(({ id, reason }) => [id, reason])).toEqual([
      [both[0], 'forbidden'],
      [both[1], null],
    ]);
    expect(nobodys.count).toBe(0);
    expect(await viewGroup(phone.memory, G2)).toMatchObject({
      reason: 'forbidden',
      entities: [{ id: uuid('thing', 2) }],
    });
  });

  it.each<[string, Session]>([
    ['she herself signs up', { ...GUEST, account: uuid('account', 7) }],
    ['somebody else signs in', ANA],
  ])('is nobody\u{2019}s once %s, and is not kept in silence', async (_name, session) => {
    const { server, phone } = await refused();
    if (session !== ANA) server.enter(G, `a:${session.account}`, seat(3));
    const [first] = await phone.memory.outbox();
    phone.session = session;
    phone.signIns += 1;
    phone.requests.length = 0;
    for (let n = 0; n < 4; n += 1) {
      // It is not done: something is here that was never sent.
      expect(await phone.client.sync()).toMatchObject({ status: 'waiting', discarded: 0 });
      phone.clock.advance(60_000);
    }
    expect((await phone.memory.meta()).backoff).toBe(0);
    expect(phone.requests.some(hasOps)).toBe(false);
    expect(server.groups.has(G2)).toBe(false);

    const list = await reviewList(phone.memory);
    expect(list).toEqual({
      mine: [],
      nobodys: { count: 2, oldest: first?.queuedAt, ids: both },
      signedOut: { count: 0, oldest: null },
    });
    expect(await viewGroup(phone.memory, G2)).toBeNull();
    expect((await viewGroups(phone.memory)).map(({ id }) => id)).toEqual([G]);
    expect(JSON.stringify([list, await viewGroups(phone.memory)])).not.toContain('SENTINEL');

    // The list can take it out, and then all is done.
    for (const id of list.nobodys.ids) await dropQueued(phone.memory, id);
    expect((await phone.client.sync()).status).toBe('done');
  });

  it('leaves what she typed in the group she is in to her when she signs up', async () => {
    const { server, phone } = await refused();
    const account = uuid('account', 7);
    server.enter(G, `a:${account}`, seat(3));
    await type(phone, addBill(3, [seat(1), seat(3)]));
    phone.session = { ...GUEST, account };
    phone.signIns += 1;
    await phone.client.sync();
    expect(server.landed.get(uuid('op', 3))).toMatchObject({ account, seat: seat(3) });
    expect((await reviewList(phone.memory)).nobodys.ids).toEqual(both);
  });
});

describe('a bill that was typed before the phone knew who was here', () => {
  it('and that may be of somebody else keeps the round waiting until it is taken out', async () => {
    const { server, phone } = world();
    const by = { tag: null, account: null, seat: null };
    await phone.memory.commit({
      outboxPut: [queued(addBill(1), 1, { by, reason: 'identity' })],
    });
    for (let n = 0; n < 2; n += 1)
      expect(await phone.client.sync()).toMatchObject({ status: 'waiting', discarded: 0 });
    expect(server.landed.has(uuid('op', 1))).toBe(false);
    await dropQueued(phone.memory, uuid('op', 1));
    expect((await phone.client.sync()).status).toBe('done');
  });
});

describe('a session that ends while something waits', () => {
  it('leaves it counted as waiting for a sign-in, and the sign-in sends it', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    const [item] = await phone.memory.outbox();
    phone.session = null;
    expect((await phone.client.sync()).status).toBe('signed_out');
    expect(await reviewList(phone.memory)).toEqual({
      mine: [],
      nobodys: { count: 0, oldest: null, ids: [] },
      signedOut: { count: 1, oldest: item?.queuedAt },
    });
    phone.session = ANA;
    phone.signIns += 1;
    expect((await phone.client.sync()).status).toBe('done');
    expect(server.landed.has(uuid('op', 1))).toBe(true);
    expect((await reviewList(phone.memory)).signedOut.count).toBe(0);
  });
});

describe('a bill of a guest in a group that the phone has left', () => {
  it('is counted, not shown, and hers again when the group is back', async () => {
    const { server } = world();
    server.addName(G, seat(3), 'Mom');
    server.enter(G, `d:${GUEST.tag}`, seat(3));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    await type(phone, addBill(1));
    server.leave(G, `d:${GUEST.tag}`, 'link_reset');
    expect((await phone.client.sync()).status).toBe('waiting');
    expect(await reviewList(phone.memory)).toMatchObject({
      mine: [],
      nobodys: { count: 1, ids: [uuid('op', 1)] },
    });
    server.enter(G, `d:${GUEST.tag}`, seat(3));
    expect((await phone.client.sync()).status).toBe('done');
    expect(server.landed.has(uuid('op', 1))).toBe(true);
  });
});

describe('what is given up', () => {
  /** Ana's phone with a bill of hers in the queue, which Bruno signed in on. */
  async function handedOver(): Promise<{ server: LedgerServer; phone: Phone }> {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.session = BRUNO;
    phone.signIns += 1;
    return { server, phone };
  }

  it('is told once, wherever the app was stopped on the way', async () => {
    const whole = (await handedOver()).phone;
    await whole.client.sync();
    expect(whole.commits).toBeGreaterThan(4);
    for (let kept = 0; kept < whole.commits; kept += 1) {
      const { phone } = await handedOver();
      phone.commitsLeft = kept;
      await phone.client.sync().catch(() => undefined);
      phone.start();
      await phone.client.sync();
      expect(await phone.memory.outbox()).toEqual([]);
      expect(await takeDiscarded(phone.memory)).toBe(1);
      expect(await takeDiscarded(phone.memory)).toBe(0);
    }
  });

  it('adds up until the app takes it, through every wipe', async () => {
    const { phone } = await handedOver();
    expect((await phone.client.sync()).discarded).toBe(1);
    await type(phone, addBill(2), addBill(3));
    phone.session = ANA;
    phone.signIns += 1;
    expect((await phone.client.sync()).discarded).toBe(2);
    phone.session = null;
    expect((await phone.client.sync()).status).toBe('signed_out');
    phone.before = answers(problem(401, 'device_revoked'));
    expect((await phone.client.sync()).status).toBe('device_revoked');
    expect((await phone.memory.meta()).identity).toBeNull();
    expect(await takeDiscarded(phone.memory)).toBe(3);
  });

  it('is not told of again by a round that gives nothing up', async () => {
    const { phone } = await handedOver();
    await phone.client.sync();
    expect((await phone.client.sync()).discarded).toBe(0);
    expect((await phone.memory.meta()).discarded).toBe(1);
  });
});

describe('what a phone remembers of the last person', () => {
  /** Refuses every op for the day, as at Ana's limit. */
  function atLimit(server: LedgerServer, phone: Phone): void {
    phone.before = (r) => {
      if (!hasOps(r)) return null;
      const { ops, ...rest } = r.body as SyncRequest;
      const reply = server.handle(phone.session, { ...r, body: { ...rest, ops: [] } });
      return edited(reply, (body) => {
        const limit = { status: 429, code: 'daily_cap', retry_after: 40_000 } as const;
        body.results = ops.map(({ id }) => ({ id, ...limit }));
      });
    };
  }

  it.each([false, true])('does not hold the next one back (in another tab: %s)', async (other) => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    atLimit(server, phone);
    await phone.client.sync();
    phone.before = () => null;
    const first = phone.client;
    const second = other ? phone.start() : first;
    phone.session = BRUNO;
    phone.signIns += 1;
    await second.sync();
    await type(phone, addBill(2));
    await first.sync();
    expect(server.landed.get(uuid('op', 2))).toMatchObject(BRUNO);
    expect(await phone.memory.outbox()).toEqual([]);
  });

  it.each([false, true])(
    'does not hold back an account that signs in where a guest was (in another tab: %s)',
    async (other) => {
      const server = new LedgerServer();
      addShared(server, G);
      server.addName(G, seat(3), 'Mom');
      server.enter(G, `d:${GUEST.tag}`, seat(3));
      const phone = new Phone(server, GUEST);
      await phone.client.sync();
      await type(phone, addBill(1));
      atLimit(server, phone);
      const mine = phone.client;
      await mine.sync();
      phone.before = () => null;
      phone.session = { ...ANA, tag: GUEST.tag };
      phone.signIns += 1;
      await (other ? phone.start() : mine).sync();
      await type(phone, addBill(2));
      await mine.sync();
      expect(server.landed.get(uuid('op', 2))).toMatchObject({ account: ANA.account });
    },
  );

  it('is not in the way of the first change either that the next one makes at once', async () => {
    const { server } = world();
    server.addName(G, seat(3), 'Mom');
    server.enter(G, `d:${GUEST.tag}`, seat(3));
    const phone = new Phone(server, GUEST);
    const mine = phone.client;
    await mine.sync();
    server.broken.group = G;
    for (let n = 0; n < 4; n += 1) await mine.sync();
    server.broken.group = null;
    // Another tab hears of the sign-in; this one still leaves the group alone for the guest.
    phone.session = { ...ANA, tag: GUEST.tag };
    phone.signIns += 1;
    await phone.start().sync();
    phone.requests.length = 0;
    await mine.sendNow(addBill(2));
    expect(Object.keys(phone.syncs[0]?.cursors ?? {})).toEqual([G]);
  });

  it('is kept for the person themselves', async () => {
    const { server, phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    atLimit(server, phone);
    await phone.client.sync();
    phone.before = () => null;
    await phone.client.sync();
    expect(server.landed.size).toBe(0);
  });

  it('is not in what the next person hears', async () => {
    const { server, phone } = world();
    server.addGroup(G2, { [seat(1)]: 'Ana' }, { [`a:${ANA.account}`]: seat(1) });
    await phone.client.sync();
    server.leave(G2, `a:${ANA.account}`, 'removed');
    server.limits.rows = 1;
    for (const n of [8, 9])
      server.putBill(G, uuid('thing', n), bill(uuid('thing', n), [seat(1), seat(2)]));
    // Bruno signs in between two pages of Ana's.
    phone.after = (_r, reply) => {
      phone.after = (_r2, later) => later;
      phone.session = BRUNO;
      return reply;
    };
    expect((await phone.client.sync()).gone).toEqual([]);
    expect((await phone.memory.meta()).identity).toEqual(BRUNO);
  });
});

describe('a guest after another guest', () => {
  it('has a phone that was emptied first', async () => {
    const { server } = world();
    addShared(server, G2);
    const next = { tag: BRUNO.tag, account: null };
    server.enter(G, `d:${GUEST.tag}`, seat(1));
    server.enter(G2, `d:${next.tag}`, seat(2));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    await type(phone, createGroup(1, uuid('group', 3)));
    phone.session = next;
    phone.signIns += 1;
    const held: string[][] = [];
    const { commit } = phone.store;
    phone.store.commit = async (c) => {
      await commit(c);
      const { identity } = await phone.memory.meta();
      if (identity?.tag === next.tag) held.push((await phone.memory.groups()).map(({ id }) => id));
    };
    await phone.client.sync();
    expect(held.length).toBeGreaterThan(0);
    for (const ids of held) expect(ids).toEqual([G2]);
    // Nor does it show what the first one only typed.
    expect((await viewGroups(phone.memory)).map(({ id }) => id)).toEqual([G2]);
    expect(await phone.memory.outbox()).toHaveLength(1);
  });

  it('is the same one when the name is, on another device too', async () => {
    const { server } = world();
    server.enter(G, `d:${GUEST.tag}`, seat(1));
    const phone = new Phone(server, GUEST);
    // Typed before the phone knew who was using it, and not sent for want of a connection.
    await type(phone, addBill(1));
    phone.before = (r) => (hasOps(r) ? { kind: 'offline' } : null);
    await phone.client.sync();
    const by = { ...GUEST, seat: seat(1) };
    expect((await phone.memory.outbox()).map((item) => item.by)).toEqual([by]);
    const again = { tag: BRUNO.tag, account: null };
    server.enter(G, `d:${again.tag}`, seat(1));
    phone.session = again;
    phone.signIns += 1;
    phone.before = () => null;
    expect((await phone.client.sync()).discarded).toBe(0);
    expect(server.landed.get(uuid('op', 1))).toMatchObject({ ...again, seat: seat(1) });
  });

  it('who claimed the name elsewhere and signs in here has the bill sent after all', async () => {
    const { server } = world();
    server.addName(G, seat(3), 'Mom');
    server.enter(G, `d:${GUEST.tag}`, seat(3));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    await type(phone, addBill(1));
    const account = uuid('account', 7);
    server.leave(G, `d:${GUEST.tag}`, 'claimed');
    server.enter(G, `a:${account}`, seat(3));
    await phone.client.sync();
    expect((await phone.memory.outbox()).map(({ reason }) => reason)).toEqual(['claimed']);
    phone.session = { ...GUEST, account };
    phone.signIns += 1;
    await phone.client.sync();
    expect(await phone.memory.outbox()).toEqual([]);
    expect(server.landed.get(uuid('op', 1))).toMatchObject({ account, seat: seat(3) });
  });

  it('does not have a claimed bill sent for somebody else who gets the group', async () => {
    const { server } = world();
    server.addName(G, seat(3), 'Mom');
    server.enter(G, `d:${GUEST.tag}`, seat(3));
    const phone = new Phone(server, GUEST);
    await phone.client.sync();
    await type(phone, addBill(1));
    server.leave(G, `d:${GUEST.tag}`, 'claimed');
    await phone.client.sync();
    phone.session = ANA;
    phone.signIns += 1;
    expect((await phone.client.sync()).discarded).toBe(1);
    expect(server.landed.size).toBe(0);
  });
});

describe('a change made before the phone knew who was using it', () => {
  it('is not made for somebody who signs in meanwhile', async () => {
    const { server, phone } = world();
    phone.script.push(() => {
      phone.session = BRUNO;
      phone.signIns += 1;
      return { kind: 'offline' };
    });
    phone.script.push(() => null);
    const first = phone.client.sendNow(addBill(1));
    expect(await first).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });

  it('is not made for the second of two people the server names', async () => {
    const { server, phone } = world();
    phone.after = (_r, reply) => {
      phone.after = (_r2, late) => late;
      phone.session = BRUNO;
      return reply;
    };
    expect(await phone.client.sendNow(addBill(1))).toEqual({ problem: 'identity' });
    expect(server.landed.size).toBe(0);
  });
});

describe('a session that ended', () => {
  it('for good, from elsewhere, says how much of what waited went with it', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1), addBill(2));
    const [first] = await phone.memory.outbox();
    await phone.memory.commit({ outboxPut: [{ ...first, reason: 'seat_cap' } as OutboxItem] });
    phone.before = answers(problem(401, 'device_revoked'));
    const outcome = await phone.client.sync();
    expect(outcome).toMatchObject({ status: 'device_revoked', discarded: 2 });
    expect(await takeDiscarded(phone.memory)).toBe(2);
    // It is counted once.
    expect((await phone.client.sync()).discarded).toBe(0);
  });

  it('leaves an empty store when the device was revoked', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    phone.before = answers(problem(401, 'device_revoked'));
    expect((await phone.client.sync()).status).toBe('device_revoked');
    expect(JSON.parse(phone.memory.dump())).toEqual(JSON.parse(await emptied(1)));
  });

  it('leaves the queue alone when it was signed out', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    const outbox = (await phone.memory.outbox()).map((item) => ({ ...item, tries: 1 }));
    phone.session = null;
    expect((await phone.client.sync()).status).toBe('signed_out');
    expect(await phone.memory.outbox()).toEqual(outbox);
    const empty = JSON.parse(await emptied()) as object;
    const kept = JSON.parse(phone.memory.dump()) as { outbox: object };
    expect(kept).toEqual({ ...empty, outbox: kept.outbox });
  });

  it('never gives what nobody\u{2019}s name was on to the next person', async () => {
    const { server, phone } = world();
    phone.session = null;
    await type(phone, createGroup(1, G2), addBill(2, [seat(1)], { g: G2 }));
    expect((await phone.client.sync()).status).toBe('signed_out');
    const reasons = async (): Promise<unknown[]> =>
      (await phone.memory.outbox()).map(({ reason }) => reason);
    expect(await reasons()).toEqual(['identity', 'identity']);
    phone.session = BRUNO;
    phone.signIns += 1;
    for (let n = 0; n < 2; n += 1) await phone.client.sync();
    expect(await reasons()).toEqual(['identity', 'identity']);
    expect((await phone.memory.outbox()).map(({ by }) => by.tag)).toEqual([null, null]);
    expect(phone.requests.some(hasOps)).toBe(false);
    expect(server.groups.has(G2)).toBe(false);
  });

  it.each<[string, Reply, string]>([
    ['a page of 500', { kind: 'blocked', status: 500 }, 'waiting'],
    ['our 500', problem(500, 'internal'), 'waiting'],
    ['our 503', problem(503, 'maintenance', { retryAfter: 300 }), 'maintenance'],
    ['another 401', problem(401, 'token_invalid'), 'waiting'],
    ['a 403', problem(403, 'bad_origin'), 'waiting'],
    ['a 404', problem(404, 'not_found'), 'waiting'],
    ['no network', { kind: 'offline' }, 'offline'],
  ])('is not what %s means: everything stays', async (_name, reply, status) => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    const before = phone.memory.dump();
    phone.before = answers(reply);
    expect((await phone.client.sync()).status).toBe(status);
    const { meta, ...rest } = JSON.parse(phone.memory.dump()) as { meta: object };
    const { meta: old, ...was } = JSON.parse(before) as { meta: object };
    expect({ ...meta, nextAt: 0, backoff: 0 }).toEqual({ ...old, nextAt: 0, backoff: 0 });
    const calm = (value: unknown): unknown =>
      JSON.parse(JSON.stringify(value).replace(/"tries":\d+/g, '"tries":0'));
    expect(calm(rest)).toEqual(calm(was));
  });
});

describe('an answer to a question from before a sign-in', () => {
  /** Holds the answer of the next request back until the person has signed in. */
  function signInMeanwhile(phone: Phone, reply: Reply | null): void {
    phone.script.push(() => {
      phone.session = ANA;
      phone.signIns += 1;
      return reply;
    });
  }

  it.each([problem(401, 'signed_out'), problem(401, 'device_revoked')])(
    'ends nobody\u{2019}s session',
    async (late) => {
      const { server } = world();
      server.enter(G, `d:${GUEST.tag}`, seat(1));
      server.putBill(G, uuid('thing', 9), bill(uuid('thing', 9), [seat(1), seat(2)]));
      const phone = new Phone(server, GUEST);
      await phone.client.sync();
      await type(phone, addBill(1));
      const before = without(phone.memory.dump());
      signInMeanwhile(phone, late);
      const commits: unknown[] = [];
      const { commit } = phone.store;
      phone.store.commit = async (c) => {
        commits.push(c.wipe);
        await commit(c);
      };
      expect((await phone.client.sync()).status).toBe('done');
      expect(commits.every((wipe) => wipe === undefined)).toBe(true);
      expect(await phone.memory.outbox()).toEqual([]);
      expect(server.head(G, uuid('thing', 1))).toBeDefined();
      expect(before).not.toEqual(without(phone.memory.dump()));
      expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
    },
  );

  it('is not stored either', async () => {
    const { server, phone } = world();
    phone.session = GUEST;
    server.enter(G, `d:${GUEST.tag}`, seat(2));
    phone.after = (_r, reply) => {
      if (phone.signIns > 0) return reply;
      phone.signIns += 1;
      phone.session = ANA;
      return reply;
    };
    await phone.client.sync();
    expect(phone.syncs.map(({ tag }) => tag).slice(0, 2)).toEqual([null, null]);
    expect((await phone.memory.meta()).identity).toEqual(ANA);
  });

  it('that comes while a group loads does not end the session', async () => {
    const { server, phone } = world();
    phone.before = (r) => {
      if (!r.path.includes('bootstrap') || phone.signIns > 0) return null;
      phone.signIns += 1;
      return problem(401, 'signed_out');
    };
    expect((await phone.client.sync()).status).toBe('done');
    expect(await copyOf(phone, G)).toEqual(truthOf(server, G));
  });
});

describe('a request that the page has ended', () => {
  it('ends the round, which asks nothing more and blames no change', async () => {
    const { phone } = world();
    await phone.client.sync();
    await type(phone, addBill(1));
    const { length } = phone.requests;
    phone.before = answers({ kind: 'ended' });
    expect(await phone.client.sync()).toMatchObject({ status: 'busy', discarded: 0 });
    expect(phone.requests).toHaveLength(length + 1);
    expect(await phone.memory.outbox()).toMatchObject([{ reason: null }]);
  });
});
